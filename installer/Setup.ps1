# SodaGlow —— 安装程序
#
#   powershell -ExecutionPolicy Bypass -File installer\Setup.ps1
#   powershell -ExecutionPolicy Bypass -File installer\Setup.ps1 -Preview ready
#   powershell -ExecutionPolicy Bypass -File installer\Setup.ps1 -Silent
#   powershell -ExecutionPolicy Bypass -File installer\Setup.ps1 -Silent -Action Uninstall
#   powershell -ExecutionPolicy Bypass -File installer\Setup.ps1 -KeepIcon
#
# 界面层是 Ui.xaml（WPF），由本脚本用 XamlReader 加载。
# 安装 / 卸载 / 检测 / 提权全部复用 AmllCommon.ps1，这里不改它们的行为，
# 只负责把 Log 回调搬回主线程。
#
# 注意：本文件必须带 UTF-8 BOM。powershell.exe -File 按 ANSI 读无 BOM 的文件，
# 中文会全部变乱码。

[CmdletBinding()]
param(
  # 由提权后的进程传入，用来直接锁定目标客户端
  [string]$AppDir,
  # 静默模式：不开界面，给脚本和批量部署用
  [switch]$Silent,
  [ValidateSet('Install', 'Uninstall')][string]$Action = 'Install',
  # 不改客户端图标（exe 保留原厂图标）
  [switch]$KeepIcon,
  # 只渲染页面，不碰客户端。用来截图和验收。
  [ValidateSet('ready', 'running', 'done', 'failed', 'uninstall-confirm', 'uninstall-done', 'notfound', 'unsupported')]
  [string]$Preview
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $here 'AsarTool.ps1')
. (Join-Path $here 'AmllCommon.ps1')
. (Join-Path $here 'IconTool.ps1')

# 目录结构里 payload\ 是一层子目录；自解压安装包（IExpress）不支持子目录，
# 会把所有文件平铺到同一层，所以这里两种布局都要认。
$PayloadDir = Join-Path $here 'payload'
if (-not (Test-Path -LiteralPath (Join-Path $PayloadDir 'entry.js'))) { $PayloadDir = $here }

$IconPath = Join-Path $here 'assets\app.ico'
if (-not (Test-Path -LiteralPath $IconPath)) { $IconPath = Join-Path $here 'app.ico' }

# 标题字体：思源宋体子集（132 个字，31KB）。平铺布局里在根目录。
$FontPath = Join-Path $here 'assets\SodaGlow-Serif.ttf'
if (-not (Test-Path -LiteralPath $FontPath)) { $FontPath = Join-Path $here 'SodaGlow-Serif.ttf' }

$Version = '1.3.2'
$LogFile = Join-Path $env:LOCALAPPDATA 'SodaGlow\install.log'

function Write-InstallLog {
  param([string]$Text, [string]$Level = 'info')
  try {
    $dir = Split-Path -Parent $LogFile
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $line = '{0} [{1}] {2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $Level, $Text
    Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
  } catch {}
}

# ============================================================================
# 静默模式
# ============================================================================
if ($Silent) {
  $dir = $null
  if ($AppDir) { $dir = Resolve-AppDir -Path $AppDir }
  if (-not $dir) {
    $cands = @(Get-ClientCandidates)
    if ($cands.Count -gt 0) { $dir = $cands[0] }
  }
  if (-not $dir) {
    Write-Output '找不到汽水音乐客户端。'
    exit 2
  }

  $resDir = Join-Path $dir 'resources'
  if ((-not (Test-CanWrite -Path $resDir)) -and (-not (Test-Admin))) {
    # 需要提权：把自己搬到稳定位置，用管理员身份重跑一次并等它结束
    $stage = Join-Path $env:LOCALAPPDATA 'SodaGlow\installer'
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
    New-Item -ItemType Directory -Path $stage -Force | Out-Null
    Copy-Item -Path (Join-Path $here '*') -Destination $stage -Recurse -Force
    $script = Join-Path $stage 'Setup.ps1'
    $psArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
                '-File', ('"' + $script + '"'),
                '-AppDir', ('"' + $dir + '"'), '-Action', $Action, '-Silent')
    if ($KeepIcon) { $psArgs += '-KeepIcon' }
    $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $psArgs -Verb RunAs -Wait -PassThru
    exit $proc.ExitCode
  }

  $sink = { param($t, $l) Write-InstallLog -Text $t -Level $l }
  if ($Action -eq 'Uninstall') {
    $ok = Invoke-AmllUninstall -AppDir $dir -Log $sink
    try { [void](Restore-ClientIcon -AppDir $dir -Log $sink) } catch {}
    $verb = '卸载'
  } else {
    $ok = Invoke-AmllInstall -AppDir $dir -PayloadDir $PayloadDir -Log $sink
    $verb = '安装'
    if ($ok -and (-not $KeepIcon)) {
      try {
        $r = Set-ClientIcon -AppDir $dir -IconPath $IconPath -Log $sink
        if ($r.Changed.Count -gt 0) { Write-InstallLog -Text ('客户端图标已更换：' + ($r.Changed -join ', ')) -Level 'ok' }
      } catch {
        Write-InstallLog -Text ('换图标失败（不影响插件）：' + $_.Exception.Message) -Level 'warn'
      }
    }
  }
  if ($ok) {
    Write-Output ("{0}成功。日志：{1}" -f $verb, $LogFile)
    exit 0
  }
  Write-Output ("{0}失败。日志：{1}" -f $verb, $LogFile)
  exit 1
}

# ============================================================================
# 图形界面（WPF）
# ============================================================================
[System.Reflection.Assembly]::LoadWithPartialName('PresentationFramework') | Out-Null
[System.Reflection.Assembly]::LoadWithPartialName('PresentationCore') | Out-Null
[System.Reflection.Assembly]::LoadWithPartialName('WindowsBase') | Out-Null
# 图标解码用 System.Drawing，选目录用 WinForms 的 FolderBrowserDialog
[System.Reflection.Assembly]::LoadWithPartialName('System.Drawing') | Out-Null
[System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms') | Out-Null

# Per-Monitor V2：125% / 150% 缩放下 WPF 会按真实像素重排，而不是系统拉伸位图。
# 必须在创建任何窗口之前调用。
try {
  if (-not ('SodaGlowDpi' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SodaGlowDpi {
  [DllImport("user32.dll")]
  public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
}
'@
  }
  [void][SodaGlowDpi]::SetProcessDpiAwarenessContext([IntPtr](-4))
} catch {}

# ---- 颜色（与 Ui.xaml 保持一致，PowerShell 侧只做赋值用） -------------------
$brush = @{}
function Get-Brush { param([string]$Hex) return (New-Object System.Windows.Media.SolidColorBrush ([System.Windows.Media.ColorConverter]::ConvertFromString($Hex))) }
$brush.Bg       = Get-Brush '#FAF9F5'
$brush.Panel    = Get-Brush '#EFE9DE'
$brush.Line     = Get-Brush '#E6DFD8'
$brush.Title    = Get-Brush '#141413'
$brush.Body     = Get-Brush '#3D3D3A'
$brush.Muted    = Get-Brush '#6C6A64'
$brush.Primary  = Get-Brush '#A9583E'
$brush.Ok       = Get-Brush '#5DB872'
$brush.Warn     = Get-Brush '#D4A017'
$brush.Err      = Get-Brush '#C64545'

# ---- 加载 XAML -------------------------------------------------------------
$xamlPath = Join-Path $here 'Ui.xaml'
if (-not (Test-Path -LiteralPath $xamlPath)) { throw "缺少界面文件：$xamlPath" }
$win = [System.Windows.Markup.XamlReader]::Load(
  (New-Object System.Xml.XmlNodeReader ([xml](Get-Content -LiteralPath $xamlPath -Raw))))

function Get-Node { param([string]$Name) return $win.FindName($Name) }

$PageReady      = Get-Node 'PageReady'
$PageRunning    = Get-Node 'PageRunning'
$PageDone       = Get-Node 'PageDone'
$PageFailed     = Get-Node 'PageFailed'
$TitleReady     = Get-Node 'TitleReady'
$TitleRunning   = Get-Node 'TitleRunning'
$TitleDone      = Get-Node 'TitleDone'
$TitleFailed    = Get-Node 'TitleFailed'
$ClientSingle   = Get-Node 'ClientSingle'
$ClientComboBox = Get-Node 'ClientComboBox'
$LinkPick       = Get-Node 'LinkPick'
$ReadyDot       = Get-Node 'ReadyDot'
$ReadyState     = Get-Node 'ReadyState'
$ReadyPath      = Get-Node 'ReadyPath'
$ReadyHint      = Get-Node 'ReadyHint'
$UninstallNote  = Get-Node 'UninstallNote'
$UninstallText  = Get-Node 'UninstallNoteText'
$RunStep        = Get-Node 'RunStep'
$RunBar         = Get-Node 'RunBar'
$RunCount       = Get-Node 'RunCount'
$LinkDetail     = Get-Node 'LinkDetail'
$RunLogBox      = Get-Node 'RunLogBox'
$RunLogScroll   = Get-Node 'RunLogScroll'
$RunLogPanel    = Get-Node 'RunLogPanel'
$DoneLine1      = Get-Node 'DoneLine1'
$DoneLine2      = Get-Node 'DoneLine2'
$DoneWarnRow    = Get-Node 'DoneWarnRow'
$DoneDot        = Get-Node 'DoneDot'
$DoneWarn       = Get-Node 'DoneWarn'
$FailWhat       = Get-Node 'FailWhat'
$FailFix        = Get-Node 'FailFix'
$FailLogScroll  = Get-Node 'FailLogScroll'
$FailLogPanel   = Get-Node 'FailLogPanel'
$LinkUninstall  = Get-Node 'LinkUninstall'
$LinkCancel     = Get-Node 'LinkCancel'
$LinkLog        = Get-Node 'LinkLog'
$BtnPrimary     = Get-Node 'BtnPrimary'
$BtnDanger      = Get-Node 'BtnDanger'
$BtnMin         = Get-Node 'BtnMin'
$BtnClose       = Get-Node 'BtnClose'

# ---- 标题字体：思源宋体子集；加载不了就退到雅黑 Light ------------------------
$titleFont = $null
if (Test-Path -LiteralPath $FontPath) {
  try {
    $titleFont = New-Object System.Windows.Media.FontFamily(
      (New-Object System.Uri($FontPath)), '#Noto Serif SC')
  } catch { $titleFont = $null }
}
if (-not $titleFont) {
  $titleFont = New-Object System.Windows.Media.FontFamily('Microsoft YaHei UI Light')
}
foreach ($t in @($TitleReady, $TitleRunning, $TitleDone, $TitleFailed)) {
  $t.FontFamily = $titleFont
  $t.FontWeight = [System.Windows.FontWeights]::Normal   # 子集只有 Regular，锁死避免合成粗体
}

# ---- 窗口图标 -------------------------------------------------------------
if (Test-Path -LiteralPath $IconPath) {
  try {
    $bmp = Get-IconBitmap -IconPath $IconPath
    if ($bmp) {
      $src = New-Object System.Windows.Interop.Imaging.CreateBitmapSourceFromHBitmap(
        $bmp.GetHbitmap(), [IntPtr]::Zero,
        [System.Windows.Int32Rect]::Empty,
        [System.Windows.Media.Imaging.BitmapSizeOptions]::FromEmptyOptions())
      $win.Icon = $src
      $bmp.Dispose()
    }
  } catch {}
}

# ---- 状态 -----------------------------------------------------------------
$script:clients = @()
$script:info = $null
$script:busy = $false
$script:mode = 'ready'        # ready / running / done / failed / confirm
$script:curUninstall = $false
$script:lastError = ''
$script:lastErrorStep = ''
$script:iconChanged = 0
$script:logLines = New-Object System.Collections.ArrayList
$script:stepIndex = 0
$script:stepTotal = 0

# 安装 / 卸载各阶段的步骤表。序号是「真实发生」的阶段数，不是估算的百分比。
$script:InstallSteps = @(
  @{ Key = '读取并校验'; Text = '读取客户端安装包' },
  @{ Key = '备份';       Text = '备份原始文件' },
  @{ Key = '重打包';     Text = '写入插件入口' },
  @{ Key = '已更新';     Text = '更新安装包' },
  @{ Key = '投放';       Text = '投放插件文件' },
  @{ Key = '安装完成';   Text = '收尾' }
)
$script:UninstallSteps = @(
  @{ Key = '还原客户端入口'; Text = '还原客户端入口' },
  @{ Key = '还原';           Text = '写回原始文件' },
  @{ Key = '删除插件文件';   Text = '删除插件文件' },
  @{ Key = '卸载完成';       Text = '收尾' }
)

function Show-Visible { param($Node, [bool]$On) $Node.Visibility = $(if ($On) { 'Visible' } else { 'Collapsed' }) }

function Show-Page {
  param([string]$Name)
  $script:mode = $Name
  Show-Visible $PageReady   ($Name -eq 'ready')
  Show-Visible $PageRunning ($Name -eq 'running')
  Show-Visible $PageDone    ($Name -eq 'done')
  Show-Visible $PageFailed  ($Name -eq 'failed')
}

function Add-LogLine {
  param([string]$Text, [string]$Level = 'info', $Panel)
  if (-not $Text) { return }
  $tb = New-Object System.Windows.Controls.TextBlock
  $tb.Text = $Text
  $tb.FontSize = 13
  $tb.TextWrapping = 'Wrap'
  $tb.Margin = '0,0,0,6'
  switch ($Level) {
    'error' { $tb.Foreground = $brush.Err }
    'warn'  { $tb.Foreground = $brush.Warn }
    'ok'    { $tb.Foreground = $brush.Body }
    default { $tb.Foreground = $brush.Muted }
  }
  [void]$Panel.Children.Add($tb)
}

function Clear-Log {
  $RunLogPanel.Children.Clear()
  $FailLogPanel.Children.Clear()
  $script:logLines = New-Object System.Collections.ArrayList
}

# 把「哪一步失败」翻译成人话 + 给出解法
function Get-FailAdvice {
  param([string]$Text)

  if ($Text -match '没有写入权限|请以管理员身份') {
    return @{
      What = '没有权限写入客户端目录。'
      Fix  = '右键安装程序，选「以管理员身份运行」再试一次。'
    }
  }
  if ($Text -match 'app\.asar 里没有 /entry\.js|入口结构不认识') {
    return @{
      What = '这个版本的汽水音乐，插件认不出来。'
      Fix  = '客户端大版本变了，插件还没跟上。可以先卸载，等下一版插件。'
    }
  }
  if ($Text -match '入口文件不是预期内容') {
    return @{
      What = '客户端的入口文件内容和预期不一样。'
      Fix  = '为了不弄坏客户端，已经中止。换一个版本的客户端，或者等插件更新。'
    }
  }
  if ($Text -match '安装包不完整|缺少文件') {
    return @{
      What = '安装包不完整，少了文件。'
      Fix  = '重新下载一次安装包，解压到完整目录再运行。'
    }
  }
  if ($Text -match '找不到.*app\.asar') {
    return @{
      What = '选中的目录里没有汽水音乐。'
      Fix  = '点「选择其他目录」，选能看到 resources 文件夹的那一层。'
    }
  }
  if ($Text -match '读取 app\.asar 失败|头部|过小|不是有效') {
    return @{
      What = '客户端安装包读不出来。'
      Fix  = '汽水音乐可能正在更新。等它更新完、完全退出后再试一次。'
    }
  }
  return @{
    What = '安装过程中出错了。'
    Fix  = '完全退出汽水音乐再试一次。下面的日志里有完整过程。'
  }
}

function Get-ClientLabel {
  param([string]$Dir, [bool]$WithInUse = $false)
  $leaf = Split-Path -Leaf $Dir
  $ver = if ($leaf -match '^\d+(\.\d+)+') { $leaf } else { '' }
  $label = if ($ver) { "汽水音乐 $ver" } else { '汽水音乐' }
  # 只装了一个客户端时，「正在用」是废话；多版本并存时它才说明该选哪个
  if ($WithInUse -and (Test-ClientInUse -AppDir $Dir)) { $label += '（正在用）' }
  return $label
}

function Compare-Version {
  param([string]$A, [string]$B)
  try { return ([version]$A).CompareTo([version]$B) } catch { return 0 }
}

# ---- 把客户端状态刷到「准备」页 -------------------------------------------
function Set-Info {
  param($Info)

  $script:info = $Info
  $TitleReady.Text = '安装 SodaGlow'
  Show-Visible $UninstallNote $false
  Show-Visible $LinkCancel $false
  Show-Visible $BtnDanger $false
  Show-Visible $BtnPrimary $true
  Show-Visible $LinkLog $false
  $LinkUninstall.Content = '卸载'

  # 只有一个客户端时，下拉框是个会让人怀疑「是不是还有别的选择」的空控件
  if ($script:clients.Count -gt 1) {
    Show-Visible $ClientComboBox $true
    Show-Visible $ClientSingle $false
  } else {
    Show-Visible $ClientComboBox $false
    Show-Visible $ClientSingle $true
    $ClientSingle.Text = if ($Info) { Get-ClientLabel -Dir $Info.AppDir } else { '' }
  }

  if (-not $Info) {
    $ReadyState.Text = '这台电脑上没找到汽水音乐'
    $ReadyState.Foreground = $brush.Warn
    $ReadyDot.Fill = $brush.Warn
    $ReadyPath.Text = ''
    Show-Visible $ReadyHint $true
    $ReadyHint.Text = '装了的话，点上面的「选择其他目录」告诉我它在哪儿。'
    $BtnPrimary.Content = '安装'
    $BtnPrimary.IsEnabled = $false
    Show-Visible $LinkUninstall $false
    return
  }
  $ReadyPath.Text = $Info.AppDir
  Show-Visible $ReadyHint $false

  if ($Info.CompatLevel -eq 'unsupported') {
    $ReadyState.Text = '这个版本的汽水音乐，插件装不了'
    $ReadyState.Foreground = $brush.Err
    $ReadyDot.Fill = $brush.Err
    # 原因不进界面（app.asar、entry.js 这些说了也没用），留在日志里
    Show-Visible $ReadyHint $true
    $ReadyHint.Text = '客户端大版本变了，插件还没跟上。'
    $BtnPrimary.Content = '安装'
    $BtnPrimary.IsEnabled = $false
    Show-Visible $LinkUninstall ([bool]$Info.Installed)
    $LinkUninstall.IsEnabled = $true
    return
  }

  # 状态行：一句话说清版本和适配情况
  $state = if ($Info.Installed) { "已装 v{0}" -f $Info.PluginVersion } else { '还没装' }
  $compat = switch ($Info.CompatLevel) {
    'verified'   { "v{0} 已实测适配" -f $Info.Version }
    'structural' { "v{0} 没实测过，装上可能没效果" -f $Info.Version }
    default      { '' }
  }
  $ReadyState.Text = if ($compat) { "$state · $compat" } else { $state }
  $ReadyState.Foreground = $brush.Body
  $ReadyDot.Fill = switch ($Info.CompatLevel) {
    'verified'   { $brush.Ok }
    'structural' { $brush.Warn }
    default      { $brush.Muted }
  }

  $BtnPrimary.IsEnabled = $true
  if (-not $Info.Installed) {
    $BtnPrimary.Content = '安装'
  } elseif ((Compare-Version -A $Version -B $Info.PluginVersion) -gt 0) {
    $BtnPrimary.Content = '更新'
  } else {
    $BtnPrimary.Content = '重新安装'
  }
  Show-Visible $LinkUninstall ([bool]$Info.Installed)
  $LinkUninstall.IsEnabled = $true
}

function Load-Current {
  if ($script:clients.Count -eq 0) { Set-Info $null; return }
  try {
    $info = Get-ClientInfo -AppDir $script:clients[0]
  } catch {
    Set-Info $null
    $ReadyState.Text = '读取客户端信息失败'
    $ReadyState.Foreground = $brush.Err
    $ReadyDot.Fill = $brush.Err
    $ReadyPath.Text = $_.Exception.Message
    return
  }
  Set-Info $info
}

function Load-Clients {
  $script:clients = @()
  foreach ($p in @(Get-ClientCandidates)) { $script:clients += $p }

  # 提权后重开时，直接锁定原来的那个目录
  if ($AppDir) {
    $want = Resolve-AppDir -Path $AppDir
    if ($want) {
      $rest = @($script:clients | Where-Object { $_ -ine $want })
      $script:clients = @($want) + $rest
    }
  }

  $ClientComboBox.Items.Clear()
  foreach ($d in $script:clients) { [void]$ClientComboBox.Items.Add((Get-ClientLabel -Dir $d)) }
  if ($script:clients.Count -gt 0) { $ClientComboBox.SelectedIndex = 0 }

  Load-Current
}

# ---- 提权 -----------------------------------------------------------------
function Restart-Elevated {
  param([string]$Dir)
  try {
    $null = Start-AmllElevated -SourceDir $here -ScriptName 'Setup.ps1' `
      -ExtraArgs @('-AppDir', ('"' + $Dir + '"')) -Hidden
    return $true
  } catch {
    Show-Page 'ready'
    $ReadyState.Text = '提权失败'
    $ReadyState.Foreground = $brush.Err
    $ReadyDot.Fill = $brush.Err
    $ReadyPath.Text = '请右键安装程序，选「以管理员身份运行」。'
    return $false
  }
}

# ---- 进度：按真实步骤数推进，不编百分比 ------------------------------------
function Update-Step {
  param([string]$Text, [string]$Level, [bool]$Uninstall)

  $steps = if ($Uninstall) { $script:UninstallSteps } else { $script:InstallSteps }
  for ($i = $script:stepIndex; $i -lt $steps.Count; $i++) {
    if ($Text -like ('*' + $steps[$i].Key + '*')) {
      $script:stepIndex = $i + 1
      break
    }
  }
  $script:stepTotal = $steps.Count

  if ($script:stepIndex -gt 0) {
    $RunStep.Text = $steps[$script:stepIndex - 1].Text
  } else {
    $RunStep.Text = '准备中'
  }

  $frac = if ($script:stepTotal -gt 0) { $script:stepIndex / [double]$script:stepTotal } else { 0 }
  $full = 544.0   # 内容区宽度（640 - 48 - 48）
  $RunBar.Width = [Math]::Round($full * $frac, 0)
  if ($script:stepIndex -gt 0) {
    $RunCount.Text = '第 {0} 步，共 {1} 步' -f $script:stepIndex, $script:stepTotal
  }
}

function Start-Run {
  param([bool]$Uninstall)

  $script:busy = $true
  $script:curUninstall = $Uninstall
  $script:lastError = ''
  $script:lastErrorStep = ''
  $script:iconChanged = 0
  $script:stepIndex = 0
  $script:stepTotal = 0
  Clear-Log

  $TitleRunning.Text = if ($Uninstall) { '正在卸载' } else { '正在安装' }
  $RunStep.Text = '准备中'
  $RunCount.Text = ''
  $RunBar.Width = 0
  $LinkDetail.Content = '查看详情'
  Show-Visible $RunLogBox $false
  Show-Page 'running'

  Show-Visible $BtnPrimary $true
  $BtnPrimary.Content = if ($Uninstall) { '卸载中' } else { '安装中' }
  $BtnPrimary.IsEnabled = $false
  Show-Visible $BtnDanger $false
  Show-Visible $LinkUninstall $false
  Show-Visible $LinkCancel $false
  Show-Visible $LinkLog $false
}

# ---- 后台 runspace：安装不占主线程 -----------------------------------------
function Start-Job {
  param([bool]$Uninstall)

  $info = $script:info
  if (-not $info) { return }

  $resDir = Join-Path $info.AppDir 'resources'
  if ((-not (Test-CanWrite -Path $resDir)) -and (-not (Test-Admin))) {
    if (Restart-Elevated -Dir $info.AppDir) { $win.Close() }
    return
  }

  Start-Run -Uninstall:$Uninstall

  $job = [pscustomobject]@{
    Uninstall = $Uninstall
    AppDir    = $info.AppDir
    # PSCustomObject 不能事后加新属性：下面 $job.Script = {...} 会抛
    # 「找不到属性 Script」。这几个字段必须在构造时就全写出来。
    Script    = $null
    Shell     = $null
    Handle    = $null
    Queue     = New-Object System.Collections.Concurrent.ConcurrentQueue[object]
    Finished  = $false
    Result    = $null
  }

  # runspace 里不能直接碰 WPF 对象，Log 回调把消息塞进并发队列，
  # 主线程的 DispatcherTimer 把它捞出来刷界面。
  $job.Script = {
    param($Here, $PayloadDir, $IconPath, $KeepIcon, $AppDir, $Uninstall, $Queue, $LogFile)

    $ErrorActionPreference = 'Stop'
    . (Join-Path $Here 'AsarTool.ps1')
    . (Join-Path $Here 'AmllCommon.ps1')
    . (Join-Path $Here 'IconTool.ps1')

    $emit = {
      param($t, $l = 'info')
      try {
        $dir = Split-Path -Parent $LogFile
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        Add-Content -LiteralPath $LogFile -Encoding UTF8 `
          -Value ('{0} [{1}] {2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $l, $t)
      } catch {}
      $Queue.Enqueue([pscustomobject]@{ Kind = 'log'; Text = $t; Level = $l })
    }

    $ok = $false
    $iconN = 0
    $errText = ''
    try {
      if ($Uninstall) {
        $ok = Invoke-AmllUninstall -AppDir $AppDir -Log $emit
        try { [void](Restore-ClientIcon -AppDir $AppDir -Log $emit) } catch {}
      } else {
        $ok = Invoke-AmllInstall -AppDir $AppDir -PayloadDir $PayloadDir -Log $emit
        if ($ok -and (-not $KeepIcon)) {
          try {
            $r = Set-ClientIcon -AppDir $AppDir -IconPath $IconPath -Log $emit
            $iconN = $r.Changed.Count
          } catch {
            & $emit ('换图标失败（不影响插件）：' + $_.Exception.Message) 'warn'
          }
        }
      }
    } catch {
      $errText = $_.Exception.Message
      & $emit $errText 'error'
      $ok = $false
    }

    $Queue.Enqueue([pscustomobject]@{
      Kind = 'end'; Ok = [bool]$ok; Icon = $iconN; Error = $errText
    })
  }

  $rs = [runspacefactory]::CreateRunspace()
  $rs.Open()
  $ps = [powershell]::Create()
  $ps.Runspace = $rs
  [void]$ps.AddScript($job.Script)
  [void]$ps.AddArgument($here)
  [void]$ps.AddArgument($PayloadDir)
  [void]$ps.AddArgument($IconPath)
  [void]$ps.AddArgument([bool]$KeepIcon)
  [void]$ps.AddArgument($info.AppDir)
  [void]$ps.AddArgument([bool]$Uninstall)
  [void]$ps.AddArgument($job.Queue)
  [void]$ps.AddArgument($LogFile)
  $job.Shell = $ps
  $job.Handle = $ps.BeginInvoke()
  $script:job = $job

  if ($null -eq $script:pollTimer) {
    $script:pollTimer = New-Object System.Windows.Threading.DispatcherTimer
    $script:pollTimer.Interval = [TimeSpan]::FromMilliseconds(60)
    $script:pollTimer.Add_Tick({ Drain-Queue })
  }
  $script:pollTimer.Start()
}

function Drain-Queue {
  $job = $script:job
  if (-not $job) { return }

  $item = $null
  while ($job.Queue.TryDequeue([ref]$item)) {
    if ($item.Kind -eq 'log') {
      [void]$script:logLines.Add($item)
      Add-LogLine -Text $item.Text -Level $item.Level -Panel $RunLogPanel
      Add-LogLine -Text $item.Text -Level $item.Level -Panel $FailLogPanel
      Update-Step -Text $item.Text -Level $item.Level -Uninstall:$job.Uninstall
      if ($item.Level -eq 'error') {
        $script:lastError = $item.Text
      }
      $RunLogScroll.ScrollToEnd()
    } elseif ($item.Kind -eq 'end') {
      $job.Finished = $true
      $job.Result = $item
    }
  }

  if ($job.Finished) {
    $script:pollTimer.Stop()
    try { $job.Shell.EndInvoke($job.Handle) } catch {}
    try { $job.Shell.Dispose() } catch {}
    Finish-Run -Result $job.Result
    $script:job = $null
  }
}

function Finish-Run {
  param($Result)

  $script:busy = $false
  $uninstall = $script:curUninstall

  if ($Result.Ok) {
    $script:iconChanged = $Result.Icon

    if ($uninstall) {
      $TitleDone.Text = '卸载好了'
      $DoneLine1.Text = '汽水音乐已经恢复原样，歌词页和桌面歌词都移除了。'
      $DoneLine2.Text = '想再装回来，重新运行一次安装程序就行。'
    } else {
      $TitleDone.Text = '装好了'
      $DoneLine1.Text = '汽水音乐右下角会出现 SodaGlow 按钮，点它进入歌词页。'
      $DoneLine2.Text = 'Ctrl+Alt+L 开关歌词页，Esc 关闭。'
    }

    $running = [bool](Get-Process -Name 'SodaMusic' -ErrorAction SilentlyContinue)
    Show-Visible $DoneWarnRow $running
    if ($running) {
      $DoneWarn.Text = '汽水音乐正在运行，完全退出后再打开才会生效。'
      $DoneDot.Fill = $brush.Warn
    }

    Show-Page 'done'
    Show-Visible $BtnPrimary $true
    $BtnPrimary.Content = '完成'
    $BtnPrimary.IsEnabled = $true
    Show-Visible $LinkUninstall $false
    Show-Visible $BtnDanger $false
    Show-Visible $LinkCancel $false
    Show-Visible $LinkLog $false
    return
  }

  # 失败：说清哪一步、怎么解决，日志自动展开
  $advice = Get-FailAdvice -Text $script:lastError
  $TitleFailed.Text = if ($uninstall) { '没卸成功' } else { '没装成功' }
  $FailWhat.Text = $advice.What
  $FailFix.Text = $advice.Fix
  $FailLogScroll.ScrollToEnd()

  Show-Page 'failed'
  Show-Visible $BtnPrimary $true
  $BtnPrimary.Content = '重试'
  $BtnPrimary.IsEnabled = $true
  Show-Visible $BtnDanger $false
  Show-Visible $LinkUninstall $false
  Show-Visible $LinkCancel $false
  Show-Visible $LinkLog $true
}

# ---- 事件 -----------------------------------------------------------------
$BtnMin.Add_Click({ $win.WindowState = 'Minimized' })
$BtnClose.Add_Click({ if (-not $script:busy) { $win.Close() } })

$LinkDetail.Add_Click({
  $open = ($RunLogBox.Visibility -ne 'Visible')
  Show-Visible $RunLogBox $open
  $LinkDetail.Content = if ($open) { '收起详情' } else { '查看详情' }
  if ($open) { $RunLogScroll.ScrollToEnd() }
})

$LinkLog.Add_Click({
  if (Test-Path -LiteralPath $LogFile) {
    Start-Process -FilePath 'notepad.exe' -ArgumentList ('"' + $LogFile + '"')
  } else {
    Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + (Split-Path -Parent $LogFile) + '"')
  }
})

$LinkPick.Add_Click({
  if ($script:busy) { return }
  $f = New-Object System.Windows.Forms.FolderBrowserDialog
  $f.Description = '选择汽水音乐安装目录（里面能看到 resources 文件夹的那一层）'
  if ($script:info) { $f.SelectedPath = $script:info.AppDir }
  if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    $dir = Resolve-AppDir -Path $f.SelectedPath
    if (-not $dir) {
      $ReadyState.Text = '这个目录里没有汽水音乐'
      $ReadyState.Foreground = $brush.Err
      $ReadyDot.Fill = $brush.Err
      $ReadyPath.Text = $f.SelectedPath
      return
    }
    $script:clients = @($dir) + @($script:clients | Where-Object { $_ -ine $dir })
    $ClientComboBox.Items.Clear()
    foreach ($d in $script:clients) { [void]$ClientComboBox.Items.Add((Get-ClientLabel -Dir $d)) }
    $ClientComboBox.SelectedIndex = 0
    Load-Current
  }
})

$ClientComboBox.Add_SelectionChanged({
  if ($script:busy) { return }
  $i = $ClientComboBox.SelectedIndex
  if ($i -lt 0 -or $i -ge $script:clients.Count) { return }
  $picked = $script:clients[$i]
  $script:clients = @($picked) + @($script:clients | Where-Object { $_ -ine $picked })
  try { Set-Info (Get-ClientInfo -AppDir $picked) } catch {}
})

$BtnPrimary.Add_Click({
  if ($script:busy) { return }
  if ($script:mode -eq 'done') { $win.Close(); return }
  if ($script:mode -eq 'failed') { Start-Job -Uninstall:$script:curUninstall; return }
  Start-Job
})

# 卸载确认：页内原地变形，不弹框不换页
$LinkUninstall.Add_Click({
  if ($script:busy -or -not $script:info) { return }
  $script:mode = 'confirm'
  $TitleReady.Text = '卸载 SodaGlow'
  Show-Visible $UninstallNote $true
  $UninstallText.Text = '卸载会把汽水音乐恢复成原样，歌词页和桌面歌词都会消失。'
  Show-Visible $LinkUninstall $false
  Show-Visible $LinkCancel $true
  Show-Visible $BtnPrimary $false
  Show-Visible $BtnDanger $true
  $BtnDanger.IsEnabled = $true
})

$LinkCancel.Add_Click({
  if ($script:busy) { return }
  Set-Info $script:info
  $script:mode = 'ready'
})

$BtnDanger.Add_Click({
  if ($script:busy) { return }
  # Start-Job 的参数是 [bool]$Uninstall，不是 switch ——
  # 写成 `Start-Job -Uninstall` 会报「缺少参数 Uninstall 的某个参数」
  Start-Job -Uninstall $true
})

$win.Add_Closing({
  param($s, $e)
  if ($script:busy) { $e.Cancel = $true }
})

# ============================================================================
# -Preview：只渲染页面，不碰客户端
# ============================================================================
function Show-Preview {
  param([string]$Which)

  # 假数据：让每一页都处在「有内容」的状态，而不是空壳
  $fake = [pscustomobject]@{
    AppDir        = 'C:\Users\Sh1D1nk\AppData\Local\Programs\Soda Music\3.9.0'
    Version       = '3.9.0'
    InUse         = $false
    CompatLevel   = 'structural'
    CompatText    = ''
    Installed     = $false
    PluginVersion = '1.3.2'
  }
  $script:clients = @($fake.AppDir)
  $ClientComboBox.Items.Clear()
  [void]$ClientComboBox.Items.Add('汽水音乐 3.9.0')
  $ClientComboBox.SelectedIndex = 0

  switch ($Which) {
    'notfound' {
      Set-Info $null
      Show-Page 'ready'
    }
    'unsupported' {
      $fake.CompatLevel = 'unsupported'
      $fake.CompatText = '客户端入口结构不认识（app.asar 里没有 /entry.js）'
      Set-Info $fake
      Show-Page 'ready'
    }
    'uninstall-confirm' {
      $fake.Installed = $true
      Set-Info $fake
      $LinkUninstall.RaiseEvent((New-Object System.Windows.RoutedEventArgs([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)))
    }
    'running' {
      $fake.Installed = $true
      Set-Info $fake
      Start-Run
      $samples = @(
        @{ T = '读取并校验 app.asar…'; L = 'step' },
        @{ T = '入口文件校验通过。'; L = 'ok' },
        @{ T = '已备份原始 app.asar → app.asar.orig'; L = 'ok' },
        @{ T = '重打包 app.asar…'; L = 'step' },
        @{ T = 'app.asar 已更新（1,234,567 字节）'; L = 'ok' }
      )
      foreach ($s in $samples) {
        [void]$script:logLines.Add([pscustomobject]@{ Text = $s.T; Level = $s.L })
        Add-LogLine -Text $s.T -Level $s.L -Panel $RunLogPanel
        Add-LogLine -Text $s.T -Level $s.L -Panel $FailLogPanel
        Update-Step -Text $s.T -Level $s.L -Uninstall:$false
      }
      $LinkDetail.RaiseEvent((New-Object System.Windows.RoutedEventArgs([System.Windows.Controls.Primitives.ButtonBase]::ClickEvent)))
    }
    'done' {
      Set-Info $fake
      $TitleDone.Text = '装好了'
      $DoneLine1.Text = '汽水音乐右下角会出现 SodaGlow 按钮，点它进入歌词页。'
      $DoneLine2.Text = 'Ctrl+Alt+L 开关歌词页，Esc 关闭。'
      Show-Visible $DoneWarnRow $true
      $DoneWarn.Text = '汽水音乐正在运行，完全退出后再打开才会生效。'
      $DoneDot.Fill = $brush.Warn
      Show-Page 'done'
      $BtnPrimary.Content = '完成'
    }
    'uninstall-done' {
      Set-Info $fake
      $TitleDone.Text = '卸载好了'
      $DoneLine1.Text = '汽水音乐已经恢复原样，歌词页和桌面歌词都移除了。'
      $DoneLine2.Text = '想再装回来，重新运行一次安装程序就行。'
      Show-Visible $DoneWarnRow $false
      Show-Page 'done'
      $BtnPrimary.Content = '完成'
    }
    'failed' {
      Set-Info $fake
      $script:lastError = '没有写入权限：C:\Program Files\Soda Music\3.9.0\resources（请以管理员身份运行）'
      $advice = Get-FailAdvice -Text $script:lastError
      $TitleFailed.Text = '没装成功'
      $FailWhat.Text = $advice.What
      $FailFix.Text = $advice.Fix
      foreach ($s in @(
        @{ T = '读取并校验 app.asar…'; L = 'step' },
        @{ T = '入口文件校验通过。'; L = 'ok' },
        @{ T = '已备份原始 app.asar → app.asar.orig'; L = 'ok' },
        @{ T = '没有写入权限：C:\Program Files\Soda Music\3.9.0\resources（请以管理员身份运行）'; L = 'error' }
      )) {
        Add-LogLine -Text $s.T -Level $s.L -Panel $FailLogPanel
      }
      Show-Page 'failed'
      $BtnPrimary.Content = '重试'
      Show-Visible $LinkLog $true
    }
    default {
      Set-Info $fake
      Show-Page 'ready'
    }
  }
}

if ($Preview) {
  Show-Preview -Which $Preview
} else {
  Load-Clients
}

# 截图模式：画完就存图退出，不进消息循环
if ($env:SODAGLOW_SHOT) {
  $act = [Action]{}
  $win.Show()
  $win.Dispatcher.Invoke($act, [System.Windows.Threading.DispatcherPriority]::Loaded)
  Start-Sleep -Milliseconds 500
  $win.Dispatcher.Invoke($act, [System.Windows.Threading.DispatcherPriority]::Render)
  # .NET 4.0 没有 Window.DpiScaleFactor()，从窗口句柄问系统
  $hwnd = New-Object System.Windows.Interop.WindowInteropHelper($win)
  [void]$hwnd.EnsureHandle()
  $dpi = [System.Windows.Media.VisualTreeHelper]::GetDpi($win)
  $scale = $dpi.DpiScaleX
  # SODAGLOW_SCALE：按指定倍率重新光栅化，用来验证高 DPI 下文字是否发虚。
  # 矢量内容在这个倍率下重新渲染，所以边缘应该是干净的。
  if ($env:SODAGLOW_SCALE) { $scale = [double]$env:SODAGLOW_SCALE }
  $w = [int][Math]::Round($win.ActualWidth * $scale)
  $h = [int][Math]::Round($win.ActualHeight * $scale)
  $rtb = [System.Windows.Media.Imaging.RenderTargetBitmap]::new(
    $w, $h, (96 * $scale), (96 * $scale), [System.Windows.Media.PixelFormats]::Pbgra32)
  $rtb.Render($win)
  $enc = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
  $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($rtb))
  $fs = [System.IO.File]::Create($env:SODAGLOW_SHOT)
  $enc.Save($fs); $fs.Close()
  $win.Close()
  return
}

[void]$win.ShowDialog()
