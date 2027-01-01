# Return only a path selected on the PC running the gateway. No browser input.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$picker = New-Object System.Windows.Forms.FolderBrowserDialog
$picker.Description = 'Choose the installed SWG client folder containing sku0_client.toc and the .tre archives.'
$picker.ShowNewFolderButton = $false
$owner = New-Object System.Windows.Forms.Form
# Give the shell dialog a named, centered owner that is reachable from
# the taskbar even if the browser keeps foreground focus.
$owner.Text = 'SWG client folder'
$owner.StartPosition = 'CenterScreen'
$owner.FormBorderStyle = 'FixedDialog'
$owner.MaximizeBox = $false
$owner.ShowInTaskbar = $true
$owner.TopMost = $true
try {
    $owner.Show()
    $owner.Activate()
    if ($picker.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
        [Console]::WriteLine($picker.SelectedPath)
    }
} finally {
    $picker.Dispose()
    $owner.Dispose()
}
