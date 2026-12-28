import os,sys,json,subprocess,time,socket,copy,xml.etree.ElementTree as E, pathlib,urllib.request,tempfile,argparse
parser=argparse.ArgumentParser(description="Two isolated localhost Syncthing peers; only synthetic test files, no user directories.")
parser.add_argument('--binary',required=True,type=pathlib.Path,help='Verified local Syncthing v2.2.0 binary')
args=parser.parse_args()
binary=args.binary.resolve(strict=True)
if not binary.is_file(): raise SystemExit('Invalid local binary')
version=subprocess.check_output([str(binary),'--version'],text=True)
if not version.startswith('syncthing v2.2.0 '): raise SystemExit('Expected verified Syncthing v2.2.0')
root=pathlib.Path(tempfile.mkdtemp(prefix='shinian-real-sync-')).resolve()
print('Isolated temporary root:',root,flush=True)
parent=root/'isolated'
parent.mkdir(exist_ok=False)
def node(op,*args):
 r=subprocess.run(['node',str(pathlib.Path(__file__).resolve().with_name('syncthing-fixture-product.cjs')),str(parent),op,*args],check=True,capture_output=True,text=True);print(r.stdout.strip(),flush=True)
node('prepare')
p=json.loads((parent/'fixture.json').read_text())
peers=['A','B']; homes={i:root/f'home{i}' for i in peers}
for i in peers:
 homes[i].mkdir()
 subprocess.run([str(binary),'generate','--home='+str(homes[i]),'--no-port-probing'],env={**os.environ,'HOME':str(homes[i])},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
config={i:E.parse(homes[i]/'config.xml') for i in peers}
ids={i:config[i].getroot().find('device').attrib['id'] for i in peers}
dirs={i:parent/f'peer{i}'/p['suggestedTargetFolder'] for i in peers}
for d in dirs.values():d.mkdir(parents=True)
socks=[socket.socket() for _ in range(4)]
for s in socks:s.bind(('127.0.0.1',0))
ports=[s.getsockname()[1] for s in socks]
for s in socks:s.close()
gui={i:ports[n] for n,i in enumerate(peers)}
listen={i:ports[n+2] for n,i in enumerate(peers)}
keys={}
for i in peers:
 other='B' if i=='A' else 'A'; tree=config[i]; c=tree.getroot();o=c.find('options');g=c.find('gui')
 g.find('address').text=f'127.0.0.1:{gui[i]}'
 keys[i]=g.find('apikey').text
 o.find('listenAddress').text=f'tcp://127.0.0.1:{listen[i]}'
 for tag in ['globalAnnounceEnabled','localAnnounceEnabled','relaysEnabled','natEnabled','startBrowser','crashReportingEnabled','announceLANAddresses']:o.find(tag).text='false'
 o.find('urAccepted').text='-1';o.find('autoUpgradeIntervalH').text='0';o.find('reconnectionIntervalS').text='5'
 for f in list(c.findall('folder')):c.remove(f)
 device=copy.deepcopy(c.find('defaults/device')); device.attrib.update(id=ids[other],name=f'peer{other}')
 for item in list(device.findall('address')):device.remove(item)
 E.SubElement(device,'address').text=f'tcp://127.0.0.1:{listen[other]}'
 c.insert(0,device)
 folder=copy.deepcopy(c.find('defaults/folder'));folder.attrib.update(id='shinian-isolated',label='synthetic test',path=str(dirs[i]),type='sendreceive',rescanIntervalS='2',fsWatcherEnabled='false')
 for item in list(folder.findall('device')):folder.remove(item)
 for peer in peers:E.SubElement(folder,'device',id=ids[peer])
 c.insert(0,folder)
 tree.write(homes[i]/'config.xml',encoding='utf-8',xml_declaration=True)
process={}
def api(i,path,method='GET'):
 req=urllib.request.Request(f'http://127.0.0.1:{gui[i]}/rest/{path}',headers={'X-API-Key':keys[i]},method=method,data=b'' if method=='POST' else None)
 with urllib.request.urlopen(req,timeout=3) as r:
  b=r.read()
 return json.loads(b) if b else None
def wait_for(f,desc,max_s=120):
 end=time.monotonic()+max_s; err=None
 while time.monotonic()<end:
  try:
   if f(): print('PASS',desc,flush=True);return
  except Exception as e: err=type(e).__name__
  time.sleep(1)
 raise RuntimeError(f'Timed out: {desc} ({err})')
def start(i):
 log=(root/f'peer{i}.log').open('ab')
 process[i]=subprocess.Popen([str(binary),'serve','--home='+str(homes[i]),'--no-browser','--no-restart','--no-upgrade'],env={**os.environ,'HOME':str(homes[i])},stdout=log,stderr=log)
 wait_for(lambda:api(i,'system/ping')['ping']=='pong','peer'+i+' API running')
def stop(i):
 proc=process.pop(i,None)
 if proc:
  proc.terminate();proc.wait(timeout=20)
def scan(i):api(i,'db/scan?folder=shinian-isolated','POST')
def connected():return bool(api('A','system/connections')['connections'][ids['B']]['connected'] and api('B','system/connections')['connections'][ids['A']]['connected'])
def same(file,data):return file.is_file() and file.read_bytes()==data
try:
 start('A')
 node('archive')
 assert not (dirs['B']/p['suggestedArchiveSubfolder']).exists()
 print('PASS offline peer retains no false remote completion',flush=True)
 start('B')
 wait_for(connected,'two distinct real Syncthing identities connected locally')
 scan('A');scan('B')
 subdirs={i:dirs[i]/p['suggestedArchiveSubfolder'] for i in peers}
 files=[x['name'] for x in json.loads(pathlib.Path(p['manifest']).read_text())['files']]
 wait_for(lambda:all(same(subdirs['B']/f,(subdirs['A']/f).read_bytes()) for f in files),'actual three archived files transferred to peerB')
 node('verify')
 # Establish common revision for a separate synthetic conflict, then shut B down.
 name='separate-conflict.txt'; a=dirs['A']/name;b=dirs['B']/name
 a.write_bytes(b'common synthetic baseline\n');scan('A')
 wait_for(lambda:same(b,b'common synthetic baseline\n'),'common conflict baseline synced')
 stop('B')
 wait_for(lambda:not api('A','system/connections')['connections'][ids['B']]['connected'],'peerB actually disconnected')
 a.write_bytes(b'A offline revision\n');scan('A')
 b.write_bytes(b'B offline revision\n')
 # Verify source and original three records remain before reconnect and no false remote claim.
 assert all(same(subdirs['A']/f,(pathlib.Path(p['source'])/f).read_bytes()) for f in files)
 start('B');wait_for(connected,'peerB actual reconnection');scan('A');scan('B')
 def both_versions():
  da={x.read_bytes() for x in dirs['A'].glob('separate-conflict*.txt')}
  db={x.read_bytes() for x in dirs['B'].glob('separate-conflict*.txt')}
  return da==db=={b'A offline revision\n',b'B offline revision\n'}
 wait_for(both_versions,'actual conflict copies converge, both revisions preserved')
 conflict=next(x.name for x in dirs['A'].glob('separate-conflict*.txt') if x.name!=name)
 print('Real client produced conflict file (synthetic only)',conflict,flush=True)
 node('conflict',conflict)
 assert both_versions()
 node('verify')
 print('PASS_INDEPENDENT_REAL_SYNCTHING_LOCAL_TWO_PEERS',flush=True)
finally:
 for i in list(process):stop(i)
