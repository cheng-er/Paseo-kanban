Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
. (Join-Path $PSScriptRoot 'process-family.ps1')
try {
  $request = $env:ROOM_PROCESS_INPUT | ConvertFrom-Json
  function Identity($entry) {
    $command = [string]$entry.CommandLine
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($command))).Replace('-', '').ToLowerInvariant() } finally { $sha.Dispose() }
    $created = $entry.CreationDate.ToUniversalTime()
    # Expose only executable and script basenames, never task text or credential arguments.
    $summary = [string]$entry.Name
    $script = [regex]::Match($command, '(?:"([^"\r\n]+\.(?:mjs|cjs|js|ps1|cmd|bat))"|(\S+\.(?:mjs|cjs|js|ps1|cmd|bat)))(?:\s|$)', 'IgnoreCase')
    if ($script.Success) {
      $name = $script.Groups[1].Value; if (!$name) { $name = $script.Groups[2].Value }
      try { $summary += ' ' + [IO.Path]::GetFileName($name.Replace('"', '')) } catch { $summary = [string]$entry.Name }
    }
    return @{ pid = [int]$entry.ProcessId; created_at = $created.ToString('o'); command_hash = $hash; summary = $summary; elapsed_ms = [Math]::Max(0, [Math]::Floor(([DateTime]::UtcNow - $created).TotalMilliseconds)) }
  }
  function Same($expected, $actual) { return $actual -and $expected.pid -eq $actual.pid -and $expected.created_at -eq $actual.created_at -and $expected.command_hash -eq $actual.command_hash }
  if ($request.op -eq 'kill') {
    $expected = $request.identity
    if ($expected.pid -le 0 -or $expected.pid -eq $PID) { throw 'Invalid process identity' }
    $entry = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $expected.pid)
    if ($entry) {
      if (!(Same $expected (Identity $entry))) { throw 'Process creation time or command changed' }
      # Hold an OS process handle. Terminate this process object, never a later PID reuse.
      $process = [Diagnostics.Process]::GetProcessById([int]$expected.pid)
      try {
        $handle = $process.Handle
        $entry = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $expected.pid)
        if (!$entry) { $value = @{ status = 'exited' } }
        elseif (!(Same $expected (Identity $entry))) { throw 'Process creation time or command changed' }
        else { $process.Kill(); if (!$process.WaitForExit(5000)) { throw 'Process did not exit after termination' }; $value = @{ status = 'killed' } }
      } finally { $process.Dispose() }
    } else { $value = @{ status = 'exited' } }
  } else {
    $entries = @(Get-CimInstance Win32_Process)
    $byPid = @{}
    foreach ($entry in $entries) { $byPid[[int]$entry.ProcessId] = $entry }
    function Existing($identity) { if ($byPid.ContainsKey([int]$identity.pid)) { $current = Identity $byPid[[int]$identity.pid]; if (Same $identity $current) { return $current } }; return $null }
    if ($request.op -eq 'residual') {
      $runtime = RoomProviderRuntimePidSet $byPid $request.ownership.roots
      $result = @()
      foreach ($identity in $request.ownership.children) { $current = Existing $identity; if ($current -and !$runtime.ContainsKey([int]$identity.pid) -and !(RoomProviderInfrastructure $byPid[[int]$identity.pid])) { $result += $current } }
      $value = @($result)
    } elseif ($request.op -eq 'capture') {
      $pidText = [IO.File]::ReadAllText([IO.Path]::Combine($request.home, 'paseo.pid')).Trim()
      $daemonIdentity = $pidText | ConvertFrom-Json
      $daemonPid = [int]$daemonIdentity.pid
      if ($daemonPid -le 0 -or !$byPid.ContainsKey($daemonPid)) { throw 'Daemon process identity unavailable' }
      function Below([int]$child, [int]$parent) {
        $seen = @{}
        while ($byPid.ContainsKey($child) -and !$seen.ContainsKey($child)) {
          $seen[$child] = $true
          $entry = $byPid[$child]; $next = [int]$entry.ParentProcessId
          if (!$byPid.ContainsKey($next) -or $byPid[$next].CreationDate -gt $entry.CreationDate) { return $false }
          if ($next -eq $parent) { return $true }
          $child = $next
        }
        return $false
      }
      Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class RoomProcessEnvironment {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr handle, IntPtr address, byte[] data, int length, out IntPtr read);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr handle, int type, IntPtr[] info, int length, out int returned);
  static byte[] Read(IntPtr handle, long address, int length) { byte[] data = new byte[length]; IntPtr read; if (!ReadProcessMemory(handle, new IntPtr(address), data, length, out read) || read.ToInt64() != length) throw new Exception("Cannot read process environment"); return data; }
  public static string[] Session(int pid) {
    if (IntPtr.Size != 8) throw new Exception("64 bit process inspection required");
    IntPtr handle = OpenProcess(0x410, false, pid); if (handle == IntPtr.Zero) return null;
    try {
      IntPtr[] info = new IntPtr[6]; int returned; if (NtQueryInformationProcess(handle, 0, info, 48, out returned) != 0) return null;
      long parameters = BitConverter.ToInt64(Read(handle, info[1].ToInt64() + 0x20, 8), 0);
      long environment = BitConverter.ToInt64(Read(handle, parameters + 0x80, 8), 0);
      StringBuilder text = new StringBuilder(); bool previousZero = false;
      bool finished = false;
      for (int offset = 0; offset < 1048576 && !finished; offset += 512) {
        byte[] chunk = new byte[512]; IntPtr read;
        ReadProcessMemory(handle, new IntPtr(environment + offset), chunk, chunk.Length, out read);
        int count = (int)read.ToInt64(); if (count < 2) return null;
        for (int n = 0; n + 1 < count; n += 2) {
          char ch = BitConverter.ToChar(chunk, n);
          if (ch == 0 && previousZero) { finished = true; break; }
          text.Append(ch); previousZero = ch == 0;
        }
      }
      string id = null, cwd = null;
      foreach (string line in text.ToString().Split('\0')) { if (line.StartsWith("PASEO_AGENT_ID=", StringComparison.OrdinalIgnoreCase)) id = line.Substring(15); if (line.StartsWith("PASEO_AGENT_CWD=", StringComparison.OrdinalIgnoreCase)) cwd = line.Substring(16); }
      return new string[] { id, cwd };
    } catch { return null; } finally { CloseHandle(handle); }
  }
}
'@
      $roots = @(); $children = @(); $rootIds = @{}
      if ($request.previous) {
        foreach ($identity in $request.previous.roots) { $current = Existing $identity; if ($current) { $roots += $current; $rootIds[[int]$current.pid] = $true } }
        foreach ($identity in $request.previous.children) { $current = Existing $identity; if ($current -and !(RoomProviderInfrastructure $byPid[[int]$identity.pid])) { $children += $current } }
      }
      $matches = @()
      foreach ($entry in $entries) {
        if (!(Below ([int]$entry.ProcessId) $daemonPid)) { continue }
        $session = [RoomProcessEnvironment]::Session([int]$entry.ProcessId)
        if ($session -and $session[0] -eq $request.agentId -and [string]::Equals($session[1].TrimEnd('\', '/'), $request.cwd.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase)) { $matches += $entry }
      }
      foreach ($entry in $matches) {
        $nested = $false
        foreach ($candidate in $matches) { if ($entry.ProcessId -ne $candidate.ProcessId -and (Below ([int]$entry.ProcessId) ([int]$candidate.ProcessId))) { $nested = $true; break } }
        if (!$nested -and !$rootIds.ContainsKey([int]$entry.ProcessId)) { $roots += Identity $entry; $rootIds[[int]$entry.ProcessId] = $true }
      }
      foreach ($entry in $entries) {
        if ($rootIds.ContainsKey([int]$entry.ProcessId) -or (RoomProviderInfrastructure $entry)) { continue }
        foreach ($root in $roots) { if (Below ([int]$entry.ProcessId) ([int]$root.pid)) { $children += Identity $entry; break } }
      }
      # No root is valid for a closed session only when earlier ownership is available.
      if (!$roots.Count -and !$request.previous) { throw 'Session provider tree could not be verified' }
      $runtime = RoomProviderRuntimePidSet $byPid $roots
      $unique = @{}; foreach ($child in $children) { if (!$runtime.ContainsKey([int]$child.pid)) { $unique[[int]$child.pid] = $child } }
      $value = @{ roots = @($roots); children = @($unique.Values) }
    } else { throw 'Unknown process operation' }
  }
  @{ ok = $true; value = $value } | ConvertTo-Json -Depth 12 -Compress
} catch {
  @{ ok = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress
  exit 1
}
