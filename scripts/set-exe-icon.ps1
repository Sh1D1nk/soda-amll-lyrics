# 把 ICO 的图标资源写进已经生成的 exe。
#
# IExpress 的 SED 文件不支持自定义图标（它只会套用 wextract.exe 自带的图标），
# 所以只能在打包完成后直接改 PE 资源。资源读写逻辑在 installer\IconTool.ps1 里，
# 安装器换客户端图标用的是同一份代码。
#
#   powershell -ExecutionPolicy Bypass -File scripts\set-exe-icon.ps1 -Exe <exe> -Ico <ico>

[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Exe,
  [Parameter(Mandatory)][string]$Ico
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Exe)) { throw "找不到 exe：$Exe" }
if (-not (Test-Path -LiteralPath $Ico)) { throw "找不到 ico：$Ico" }

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
. (Join-Path $root 'installer\IconTool.ps1')

$info = [ExeIconReplacer]::Apply($Exe, $Ico)
Write-Host "    已写入图标 $info" -ForegroundColor Green
