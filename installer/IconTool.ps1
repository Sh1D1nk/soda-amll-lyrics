# IconTool.ps1 —— 把汽水音乐客户端的图标换成 SodaGlow 的图标。
#
# 两件事：
#   1. 改 exe 的 PE 资源（RT_ICON / RT_GROUP_ICON），让任务栏、窗口、文件资源管理器
#      里看到的都是新图标。
#   2. 改指向这些 exe 的快捷方式（桌面 / 开始菜单 / 任务栏固定项）的 IconLocation。
#
# ⚠️ 改 PE 资源会破坏 exe 的 Authenticode 数字签名。Windows 会显示"发布者未知"，
#    客户端自己的完整性校验如果检查签名也会失败。所以：
#    · 改之前必须完整备份原 exe（<exe>.sodaglow-orig），卸载时原样还原
#    · 客户端正在运行时改不了（文件被占用），函数会跳过并说明原因
#    · 客户端自动更新会覆盖 exe，图标会丢，重装一次即可
#
# 快捷方式指向的 ico 不能放在安装器目录里：自解压包（IExpress）退出时会删掉
# 解压出来的临时目录。所以先把 ico 复制到 %LOCALAPPDATA%\SodaGlow\ 再引用。

# ---- PE 图标资源读写 -------------------------------------------------------
if (-not ('ExeIconReplacer' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

public static class ExeIconReplacer
{
    const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
    const int RT_ICON = 3;
    const int RT_GROUP_ICON = 14;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr LoadLibraryEx(string file, IntPtr reserved, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool FreeLibrary(IntPtr module);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name, ushort language, byte[] data, uint size);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool EndUpdateResource(IntPtr update, bool discard);

    delegate bool EnumNameProc(IntPtr module, IntPtr type, IntPtr name, IntPtr param);
    delegate bool EnumLangProc(IntPtr module, IntPtr type, IntPtr name, ushort language, IntPtr param);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool EnumResourceNames(IntPtr module, IntPtr type, EnumNameProc callback, IntPtr param);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool EnumResourceLanguages(IntPtr module, IntPtr type, IntPtr name, EnumLangProc callback, IntPtr param);

    public static string Apply(string exePath, string icoPath)
    {
        byte[] ico = File.ReadAllBytes(icoPath);
        if (BitConverter.ToUInt16(ico, 0) != 0 || BitConverter.ToUInt16(ico, 2) != 1)
            throw new InvalidDataException("不是合法的 ICO 文件：" + icoPath);

        int count = BitConverter.ToUInt16(ico, 4);
        var images = new List<byte[]>(count);
        var entries = new List<byte[]>(count);
        for (int i = 0; i < count; i++)
        {
            int at = 6 + i * 16;
            int size = BitConverter.ToInt32(ico, at + 8);
            int offset = BitConverter.ToInt32(ico, at + 12);
            byte[] img = new byte[size];
            Array.Copy(ico, offset, img, 0, size);
            images.Add(img);

            byte[] entry = new byte[16];
            Array.Copy(ico, at, entry, 0, 16);
            entries.Add(entry);
        }

        // GRPICONDIR：ICONDIRENTRY 去掉 4 字节的 offset，换成 2 字节的资源 id
        byte[] group;
        using (var ms = new MemoryStream())
        using (var bw = new BinaryWriter(ms))
        {
            bw.Write((ushort)0);
            bw.Write((ushort)1);
            bw.Write((ushort)count);
            for (int i = 0; i < count; i++)
            {
                byte[] e = entries[i];
                bw.Write(e[0]);
                bw.Write(e[1]);
                bw.Write(e[2]);
                bw.Write(e[3]);
                bw.Write(BitConverter.ToUInt16(e, 4));
                bw.Write(BitConverter.ToUInt16(e, 6));
                bw.Write(BitConverter.ToInt32(e, 8));
                bw.Write((ushort)(i + 1));
            }
            bw.Flush();
            group = ms.ToArray();
        }

        var iconNames = new List<IntPtr>();
        var groupNames = new List<IntPtr>();
        var languages = new List<ushort>();

        IntPtr module = LoadLibraryEx(exePath, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE);
        if (module == IntPtr.Zero)
            throw new Exception("LoadLibraryEx 失败，错误码 " + Marshal.GetLastWin32Error());

        try
        {
            EnumResourceNames(module, (IntPtr)RT_ICON,
                delegate(IntPtr m, IntPtr t, IntPtr n, IntPtr p) { iconNames.Add(n); return true; }, IntPtr.Zero);
            EnumResourceNames(module, (IntPtr)RT_GROUP_ICON,
                delegate(IntPtr m, IntPtr t, IntPtr n, IntPtr p) { groupNames.Add(n); return true; }, IntPtr.Zero);

            foreach (IntPtr n in groupNames)
                EnumResourceLanguages(module, (IntPtr)RT_GROUP_ICON, n,
                    delegate(IntPtr m, IntPtr t, IntPtr nm, ushort lg, IntPtr p) { if (!languages.Contains(lg)) languages.Add(lg); return true; }, IntPtr.Zero);
            foreach (IntPtr n in iconNames)
                EnumResourceLanguages(module, (IntPtr)RT_ICON, n,
                    delegate(IntPtr m, IntPtr t, IntPtr nm, ushort lg, IntPtr p) { if (!languages.Contains(lg)) languages.Add(lg); return true; }, IntPtr.Zero);
        }
        finally
        {
            FreeLibrary(module);
        }

        if (languages.Count == 0) languages.Add(1033);

        IntPtr update = BeginUpdateResource(exePath, false);
        if (update == IntPtr.Zero)
            throw new Exception("BeginUpdateResource 失败，错误码 " + Marshal.GetLastWin32Error());

        try
        {
            // data 传 null、size 传 0 即删除该资源
            foreach (IntPtr n in iconNames)
                foreach (ushort lg in languages)
                    UpdateResource(update, (IntPtr)RT_ICON, n, lg, null, 0);
            foreach (IntPtr n in groupNames)
                foreach (ushort lg in languages)
                    UpdateResource(update, (IntPtr)RT_GROUP_ICON, n, lg, null, 0);

            ushort lang = languages[0];
            for (int i = 0; i < images.Count; i++)
                if (!UpdateResource(update, (IntPtr)RT_ICON, (IntPtr)(i + 1), lang, images[i], (uint)images[i].Length))
                    throw new Exception("写入 RT_ICON 失败，错误码 " + Marshal.GetLastWin32Error());

            IntPtr groupName = groupNames.Count > 0 ? groupNames[0] : (IntPtr)1;
            if (!UpdateResource(update, (IntPtr)RT_GROUP_ICON, groupName, lang, group, (uint)group.Length))
                throw new Exception("写入 RT_GROUP_ICON 失败，错误码 " + Marshal.GetLastWin32Error());
        }
        finally
        {
            EndUpdateResource(update, false);
        }

        return string.Format("{0} 个尺寸：{1}", images.Count, string.Join(", ", ImageLabels(entries)));
    }

    static string[] ImageLabels(List<byte[]> entries)
    {
        var labels = new List<string>(entries.Count);
        foreach (byte[] e in entries)
        {
            int w = e[0] == 0 ? 256 : e[0];
            int h = e[1] == 0 ? 256 : e[1];
            labels.Add(w + "x" + h);
        }
        return labels.ToArray();
    }
}
'@
}

$script:IconToolExes = @('SodaMusic.exe', 'SodaMusicLauncher.exe')

function Get-IconStorePath {
  return (Join-Path $env:LOCALAPPDATA 'SodaGlow\app.ico')
}

# 从 ICO 里取出最大那一帧的图像。
# 不能用 [Icon]::ToBitmap()：Windows 的 ico 常把 256x256 那一帧存成内嵌 PNG，
# ToBitmap 处理不了，会画出彩色噪点。所以这里直接把 PNG 帧原样抠出来解码。
function Get-IconBitmap {
  param([Parameter(Mandatory = $true)][string]$IconPath)

  try {
    $bytes = [System.IO.File]::ReadAllBytes($IconPath)
    if ($bytes.Length -lt 6) { return $null }
    if ([BitConverter]::ToUInt16($bytes, 0) -ne 0) { return $null }
    if ([BitConverter]::ToUInt16($bytes, 2) -ne 1) { return $null }

    $count = [BitConverter]::ToUInt16($bytes, 4)
    $bestW = 0; $bestSize = 0; $bestOff = 0
    for ($i = 0; $i -lt $count; $i++) {
      $at = 6 + ($i * 16)
      if ($at + 16 -gt $bytes.Length) { break }
      $w = $bytes[$at]; if ($w -eq 0) { $w = 256 }
      $sz = [BitConverter]::ToUInt32($bytes, $at + 8)
      $off = [BitConverter]::ToUInt32($bytes, $at + 12)
      if ($off + $sz -gt $bytes.Length) { continue }
      $isPng = ($bytes[$off] -eq 0x89) -and ($bytes[$off + 1] -eq 0x50) -and
               ($bytes[$off + 2] -eq 0x4E) -and ($bytes[$off + 3] -eq 0x47)
      if ($isPng -and ($w -gt $bestW)) { $bestW = $w; $bestSize = $sz; $bestOff = $off }
    }
    if ($bestW -eq 0) { return $null }

    $png = New-Object byte[] $bestSize
    [Array]::Copy($bytes, $bestOff, $png, 0, $bestSize)
    $ms = New-Object System.IO.MemoryStream(,$png)
    $img = [System.Drawing.Image]::FromStream($ms)
    # Image.FromStream 要求流在图像存活期间一直开着，把引用挂到图像上
    $img.Tag = $ms
    return $img
  } catch {
    return $null
  }
}

# 找出所有指向该客户端目录的快捷方式
function Get-ClientShortcuts {
  param([Parameter(Mandatory = $true)][string]$AppDir)

  $roots = @(
    [Environment]::GetFolderPath('Desktop'),
    [Environment]::GetFolderPath('CommonDesktopDirectory'),
    [Environment]::GetFolderPath('StartMenu'),
    [Environment]::GetFolderPath('CommonStartMenu'),
    (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')
  ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

  $found = New-Object System.Collections.ArrayList
  $shell = $null
  try {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($root in $roots) {
      foreach ($f in (Get-ChildItem -LiteralPath $root -Filter *.lnk -Recurse -ErrorAction SilentlyContinue)) {
        try {
          $sc = $shell.CreateShortcut($f.FullName)
          if ($sc.TargetPath -and $sc.TargetPath.StartsWith($AppDir, [StringComparison]::OrdinalIgnoreCase)) {
            if (-not $found.Contains($f.FullName)) { $null = $found.Add($f.FullName) }
          }
        } catch {}
      }
    }
  } catch {
    # 没有 COM 也不该让整个安装失败
  } finally {
    if ($shell) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell) } catch {} }
  }
  return $found.ToArray()
}

function Set-ShortcutIcon {
  param([string[]]$Shortcuts, [string]$IconLocation)

  if (-not $Shortcuts -or $Shortcuts.Count -eq 0) { return 0 }
  $n = 0
  $shell = $null
  try {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($l in $Shortcuts) {
      try {
        $sc = $shell.CreateShortcut($l)
        $sc.IconLocation = $IconLocation
        $sc.Save()
        $n++
      } catch {}
    }
  } catch {} finally {
    if ($shell) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell) } catch {} }
  }
  return $n
}

# 让资源管理器重新读一遍图标缓存
function Update-IconCache {
  try {
    $exe = Join-Path $env:SystemRoot 'System32\ie4uinit.exe'
    if (Test-Path -LiteralPath $exe) {
      Start-Process -FilePath $exe -ArgumentList '-show' -WindowStyle Hidden -Wait -ErrorAction SilentlyContinue
    }
  } catch {}
}

# 换成插件图标。返回 { Changed; Skipped; Shortcuts }。
function Set-ClientIcon {
  param(
    [Parameter(Mandatory = $true)][string]$AppDir,
    [Parameter(Mandatory = $true)][string]$IconPath,
    [scriptblock]$Log = { param($t, $l) }
  )
  $emit = { param($t, $l = 'info') [void](& $Log $t $l) }

  $result = [pscustomobject]@{ Changed = @(); Skipped = @(); Shortcuts = 0 }

  if (-not (Test-Path -LiteralPath $IconPath)) {
    & $emit '找不到图标文件，跳过换图标。' 'warn'
    return $result
  }

  # 客户端在跑的时候 exe 是被占用的，改不了
  $running = @(Get-Process -Name 'SodaMusic', 'SodaMusicLauncher' -ErrorAction SilentlyContinue)
  if ($running.Count -gt 0) {
    & $emit '汽水音乐正在运行，本次没有换图标。完全退出后重新运行一次安装程序即可。' 'warn'
    return $result
  }

  # ico 要放到稳定位置，自解压包的临时目录会被删
  $store = Get-IconStorePath
  try {
    $storeDir = Split-Path -Parent $store
    if (-not (Test-Path -LiteralPath $storeDir)) { New-Item -ItemType Directory -Path $storeDir -Force | Out-Null }
    Copy-Item -LiteralPath $IconPath -Destination $store -Force
  } catch {
    & $emit ('图标复制到稳定位置失败：' + $_.Exception.Message) 'warn'
    return $result
  }

  foreach ($name in $script:IconToolExes) {
    $exe = Join-Path $AppDir $name
    if (-not (Test-Path -LiteralPath $exe)) { $result.Skipped += $name; continue }

    $bak = "$exe.sodaglow-orig"
    if (-not (Test-Path -LiteralPath $bak)) {
      try { Copy-Item -LiteralPath $exe -Destination $bak -Force }
      catch {
        & $emit ("备份 $name 失败，跳过换图标：" + $_.Exception.Message) 'warn'
        continue
      }
    }

    try {
      $info = [ExeIconReplacer]::Apply($exe, $IconPath)
      $result.Changed += $name
      & $emit ("$name 图标已更换（$info）。注意：该文件的数字签名因此失效。") 'ok'
    } catch {
      & $emit ("$name 换图标失败：" + $_.Exception.Message) 'warn'
    }
  }

  $lnks = @(Get-ClientShortcuts -AppDir $AppDir)
  if ($lnks.Count -gt 0) {
    $result.Shortcuts = Set-ShortcutIcon -Shortcuts $lnks -IconLocation ($store + ',0')
    & $emit ("已更新 {0} 个快捷方式的图标。" -f $result.Shortcuts) 'ok'
  }

  if ($result.Changed.Count -gt 0 -or $result.Shortcuts -gt 0) { Update-IconCache }
  return $result
}

# 还原成客户端原厂图标。返回还原了几个 exe。
function Restore-ClientIcon {
  param(
    [Parameter(Mandatory = $true)][string]$AppDir,
    [scriptblock]$Log = { param($t, $l) }
  )
  $emit = { param($t, $l = 'info') [void](& $Log $t $l) }

  $restored = 0
  foreach ($name in $script:IconToolExes) {
    $exe = Join-Path $AppDir $name
    $bak = "$exe.sodaglow-orig"
    if (-not (Test-Path -LiteralPath $bak)) { continue }
    try {
      Copy-Item -LiteralPath $bak -Destination $exe -Force
      Remove-Item -LiteralPath $bak -Force
      $restored++
      & $emit "$name 已还原原厂图标" 'ok'
    } catch {
      & $emit ("$name 还原图标失败：" + $_.Exception.Message) 'warn'
    }
  }

  # 快捷方式指回 exe 自己
  $lnks = @(Get-ClientShortcuts -AppDir $AppDir)
  if ($lnks.Count -gt 0) {
    $shell = $null
    try {
      $shell = New-Object -ComObject WScript.Shell
      foreach ($l in $lnks) {
        try {
          $sc = $shell.CreateShortcut($l)
          $sc.IconLocation = ($sc.TargetPath + ',0')
          $sc.Save()
        } catch {}
      }
    } catch {} finally {
      if ($shell) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell) } catch {} }
    }
  }

  if ($restored -gt 0) { Update-IconCache }
  return $restored
}
