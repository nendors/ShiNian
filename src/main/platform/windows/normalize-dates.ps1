$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
while($null -ne ($line=[Console]::In.ReadLine())){
try{
$request=$line | ConvertFrom-Json
$entries=@($request.entries)
$results=[Collections.Generic.List[object]]::new()
$number=0
$lastProgress=[DateTime]::UtcNow
foreach($entry in $entries){
  try{
    if([IO.Directory]::Exists($entry.path)){$item=[IO.DirectoryInfo]::new($entry.path)}else{$item=[IO.FileInfo]::new($entry.path)}
    $item.Refresh()
    if(-not $item.Exists){throw 'Source no longer exists'}
    if($entry.expectedModified){$expected=[DateTimeOffset]::Parse($entry.expectedModified).UtcDateTime;if([Math]::Abs(($item.LastWriteTimeUtc-$expected).TotalMilliseconds) -ge 1){throw 'Source changed before date normalization'}}
    if($entry.expectedCreated){$expected=[DateTimeOffset]::Parse($entry.expectedCreated).UtcDateTime;if([Math]::Abs(($item.CreationTimeUtc-$expected).TotalMilliseconds) -ge 1){throw 'Source creation time changed before normalization'}}
    if($null -ne $entry.expectedLength -and $item.Length -ne $entry.expectedLength){throw 'Source size changed before date normalization'}
    if($entry.creation){$item.CreationTimeUtc=[DateTimeOffset]::Parse($entry.creation).UtcDateTime}
    if($entry.modified){$item.LastWriteTimeUtc=[DateTimeOffset]::Parse($entry.modified).UtcDateTime}
    $results.Add(@{path=$entry.path;ok=$true})
  }catch{$results.Add(@{path=$entry.path;ok=$false;error=$_.Exception.Message})}
  $number++
  if((([DateTime]::UtcNow)-$lastProgress).TotalMilliseconds -ge 1000 -or $number -eq $entries.Count){$lastProgress=[DateTime]::UtcNow;[Console]::Out.WriteLine((ConvertTo-Json -InputObject @{type='progress';id=$request.id;done=$number} -Compress))}
}
[Console]::Out.WriteLine((ConvertTo-Json -InputObject @{type='result';id=$request.id;results=@($results.ToArray())} -Depth 5 -Compress))
}catch{[Console]::Out.WriteLine((ConvertTo-Json -InputObject @{type='error';id=$request.id;error=$_.Exception.Message} -Compress))}
}
