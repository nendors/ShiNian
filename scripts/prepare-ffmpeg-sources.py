#!/usr/bin/env python3
"""Verify original Chromium FFmpeg source archive against the complete Git tree.
No extraction, patch execution, package installation, or app runtime network.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'licenses/electron-45.3.3-ffmpeg'
MANIFEST=json.loads((BASE/'manifest.json').read_text())
LIMIT=32*1024*1024
TOTAL_LIMIT=120*1024*1024

def obj(kind, data):
    return hashlib.sha1(kind+b' '+str(len(data)).encode()+b'\0'+data).digest()

def git_tree(entries):
    rows=[]
    for name,value in entries.items():
        key=name.encode('utf-8','surrogateescape')
        if isinstance(value,dict):
            rows.append((key+b'/',b'40000 '+key+b'\0'+git_tree(value)))
        else:
            rows.append((key,value[0]+b' '+key+b'\0'+value[1]))
    return obj(b'tree',b''.join(row for _,row in sorted(rows)))

def verify_archive(file):
    file=Path(file)
    if not file.is_file() or file.is_symlink() or not 0<file.stat().st_size<=LIMIT:
        raise ValueError('invalid FFmpeg source archive')
    root={};count=0;size=0;members=0
    with tarfile.open(file,'r:gz') as archive:
        for item in archive:
            members+=1
            name=item.name.rstrip('/')
            parts=name.split('/')
            if members>20000 or len(parts)>40 or any(not p or p in ('.','..') or '\x00' in p for p in parts):
                raise ValueError('invalid pinned source archive path/budget')
            d=root
            for p in parts[:-1]:
                d=d.setdefault(p,{})
                if not isinstance(d,dict):
                    raise ValueError('invalid source tree')
            if item.isdir():
                if not isinstance(d.setdefault(parts[-1],{}),dict):
                    raise ValueError('duplicate source path')
                continue
            if parts[-1] in d:
                raise ValueError('duplicate source path')
            if item.issym():
                mode=b'120000'
                data=item.linkname.encode('utf-8','surrogateescape')
            elif item.isfile():
                if item.size<0 or item.size>LIMIT or size+item.size>TOTAL_LIMIT:
                    raise ValueError('source exceeds read budget')
                mode=b'100755' if item.mode&0o111 else b'100644'
                stream=archive.extractfile(item)
                if stream is None:raise ValueError('missing source member')
                data=stream.read()
                if len(data)!=item.size:raise ValueError('truncated source member')
            else:
                raise ValueError('unsupported member')
            count+=1;size+=len(data)
            if count>12000 or size>TOTAL_LIMIT:raise ValueError('source exceeds budget')
            d[parts[-1]]=(mode,obj(b'blob',data))
    tree=git_tree(root).hex()
    if tree!=MANIFEST['ffmpegTree'] or count!=MANIFEST['filesInTree'] or size!=MANIFEST['contentBytes']:
        raise ValueError('FFmpeg exact Git tree mismatch')
    return {'tree':tree,'files':count,'contentBytes':size,'archiveSHA256':hashlib.sha256(file.read_bytes()).hexdigest()}

def verify_inputs():
    for row in MANIFEST['files']:
        file=BASE/row['path']
        if file.is_symlink() or not file.is_file():raise ValueError('missing upstream patch/build input')
        data=file.read_bytes()
        if len(data)!=row['bytes'] or hashlib.sha256(data).hexdigest()!=row['sha256'] or obj(b'blob',data).hex()!=row['gitBlob']:
            raise ValueError('upstream patch/build input mismatch')
    order=(BASE/'patches/.patches').read_text().splitlines()
    if order!=[Path(r['path']).name for r in MANIFEST['files'] if r['path'].startswith('patches/') and not r['path'].endswith('/.patches')]:
        raise ValueError('patch sequence mismatch')

def prepare(output, offline=None):
    verify_inputs()
    out=Path(output).resolve();out.mkdir(mode=0o700)
    target=out/'ffmpeg-source.tar.gz'
    if offline:
        source=Path(offline);verify_archive(source);shutil.copyfile(source,target)
    else:
        subprocess.run(['curl','--fail','--show-error','--silent','--proto','=https','--max-time','150','--max-filesize',str(LIMIT),'--output',str(target),MANIFEST['archiveUrl']],check=True,timeout=160)
    result=verify_archive(target)
    for row in MANIFEST['files']:
        dest=out/row['path'];dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(BASE/row['path'],dest)
    shutil.copyfile(BASE/'manifest.json',out/'manifest.json')
    (out/'VERIFIED-TREE.json').write_text(json.dumps(result,indent=2)+'\n')
    (out/'SOURCE-NOTICE.txt').write_text(
        'Original Chromium FFmpeg source archive at the verified Git tree. Apply the original Electron FFmpeg patch series in patches/.patches order. Original Electron GN arguments are included in build/. Build instructions and complete Electron source: https://github.com/electron/electron/tree/'+MANIFEST['electronCommit']+' . Chromium source pin: https://github.com/chromium/chromium/tree/'+MANIFEST['chromiumCommit']+' . This evidence does not certify binary reproduction or completeness of all distribution obligations. FFmpeg original notices are in its archive.\n')
    return result

if __name__=='__main__':
    if len(sys.argv)==3 and sys.argv[2]=='--online':
        print(json.dumps(prepare(sys.argv[1])))
    elif len(sys.argv)==4 and sys.argv[2]=='--offline':
        print(json.dumps(prepare(sys.argv[1],sys.argv[3])))
    elif len(sys.argv)==3 and sys.argv[1]=='--verify':
        verify_inputs();print(json.dumps(verify_archive(sys.argv[2])))
    else:
        raise SystemExit('usage: prepare-ffmpeg-sources.py OUTPUT --online|--offline ARCHIVE or --verify ARCHIVE')
