param(
    [Parameter(Mandatory = $true)]
    [string] $StateDir,
    [ValidateSet('start', 'stop', 'status', 'remove')]
    [string] $Action = 'status',
    [ValidateRange(1, 65535)]
    [int] $Port = 3790
)

$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$prefix = "DeepSeekSpace-$($identity.User.Value)"
$roles = @('panel', 'companion')

foreach ($role in $roles) {
    $name = "$prefix-$role"
    $existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    if ($Action -eq 'start') {
        if ($existing -and $existing.State -eq 'Running') { Stop-ScheduledTask -TaskName $name }
        $runner = Join-Path $PSScriptRoot 'run-windows.ps1'
        $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runner`" background-run $role $Port `"$StateDir`""
        $taskAction = New-ScheduledTaskAction -Execute $powershell -Argument $arguments
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
        $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        Register-ScheduledTask -TaskName $name -Action $taskAction -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
        Start-ScheduledTask -TaskName $name
    } elseif ($existing -and $Action -eq 'remove') {
        if ($existing.State -eq 'Running') { Stop-ScheduledTask -TaskName $name }
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
    } elseif ($existing -and $Action -eq 'stop') {
        Stop-ScheduledTask -TaskName $name
    } elseif ($Action -eq 'status') {
        $state = if ($existing) { $existing.State } else { 'Not registered' }
        Write-Output ("${role}: $state")
    }
}
if ($Action -eq 'start') {
    Write-Output "Panel: http://127.0.0.1:$Port"
    Write-Output "State and logs: $StateDir"
}
