$ErrorActionPreference = 'Stop'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$name = 'ClaudeGrid-' + $user.User.Value
$task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
switch ($env:CG_ACTION) {
    'install' {
        $action = New-ScheduledTaskAction -Execute $env:CG_NODE -Argument $env:CG_ARGS -WorkingDirectory $HOME
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user.Name
        $principal = New-ScheduledTaskPrincipal -UserId $user.Name -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
        if ($task) { Stop-ScheduledTask -TaskName $name }
        Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
        Start-ScheduledTask -TaskName $name
    }
    'uninstall' {
        if ($task) {
            Stop-ScheduledTask -TaskName $name
            Unregister-ScheduledTask -TaskName $name -Confirm:$false
        }
    }
    'start'   { Start-ScheduledTask -TaskName $name }
    'stop'    { Stop-ScheduledTask -TaskName $name }
    'restart' { Stop-ScheduledTask -TaskName $name; Start-ScheduledTask -TaskName $name }
    'status'  { Get-ScheduledTask -TaskName $name | Format-List TaskName, State }
    'logs'    { Get-Content -LiteralPath $env:CG_LOG -Tail 80 -Wait }
}
