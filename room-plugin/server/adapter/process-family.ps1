# Codex app-server starts its own computer-use REPL from its bundled runtime.
function RoomCodexHelper($entry) {
  return ([string]$entry.Name).ToLowerInvariant() -eq 'node.exe' -and ([string]$entry.CommandLine) -match '[\\/]OpenAI[\\/]Codex[\\/]runtimes[\\/][^"]*[\\/]@oai[\\/]cua-repl[\\/]bin[\\/]cua-repl\.mjs(?:"|\s|$)'
}

# Provider wrappers and interactive hosts are part of the session runtime, not
# canceled task commands. Do not exclude arbitrary node.exe or powershell.exe.
function RoomProviderInfrastructure($entry) {
  $name = ([string]$entry.Name).ToLowerInvariant()
  $command = [string]$entry.CommandLine
  if ($name -eq 'conhost.exe') { return $true }
  if ($name -eq 'codex-code-mode-host.exe' -or $name -eq 'node_repl.exe') { return $true }
  if (RoomCodexHelper $entry) { return $true }
  if ($name -eq 'codex.exe' -and $command -match '(?:^|\s)app-server(?:\s|$)') { return $true }
  if ($name -eq 'node.exe' -and $command -match '[\\/]codex\.js(?:"|\s|$)') { return $true }
  if ($name -eq 'node.exe' -and $command -match '[\\/]@anthropic-ai[\\/]claude-code[\\/]cli\.js(?:"|\s|$)') { return $true }
  if ($name -eq 'claude.exe' -and $command -match '(?:^|\s)--input-format\s+stream-json(?:\s|$)' -and $command -match '(?:^|\s)--output-format\s+stream-json(?:\s|$)') { return $true }
  if ($name -eq 'devin.exe' -and $command -match '(?:^|\s)acp(?:\s|$)') { return $true }
  return $false
}

# Runtime bridges are ancestors of a recognized provider runner within its
# recorded session tree. A task's children and sibling branches stay visible.
function RoomProviderRuntimePidSet($entries, $roots) {
  $runtime = @{}; $rootIds = @{}
  foreach ($root in $roots) { $rootIds[[int]$root.pid] = $true }
  foreach ($entry in $entries.Values) {
    if (!(RoomProviderInfrastructure $entry)) { continue }
    if ((([string]$entry.Name).ToLowerInvariant() -in @('conhost.exe','codex-code-mode-host.exe','node_repl.exe')) -or (RoomCodexHelper $entry)) { continue }
    $chain = @(); $seen = @{}; $cursor = [int]$entry.ProcessId
    while ($entries.ContainsKey($cursor) -and !$seen.ContainsKey($cursor)) {
      $seen[$cursor] = $true; $chain += $cursor
      if ($rootIds.ContainsKey($cursor)) { foreach ($id in $chain) { $runtime[$id] = $true }; break }
      $child = $entries[$cursor]; $parent = [int]$child.ParentProcessId
      if (!$entries.ContainsKey($parent) -or $entries[$parent].CreationDate -gt $child.CreationDate) { break }
      $cursor = $parent
    }
  }
  return $runtime
}
