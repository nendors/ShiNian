// The Foundation read/write property is authoritative. Derive the actual
// single FinderInfo bit on a private synthetic file before any real write;
// use a pinned file descriptor for the target, never write through a path.
#import <Foundation/Foundation.h>
#include <sys/stat.h>
#include <sys/file.h>
#include <sys/xattr.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static const char *attr="com.apple.FinderInfo";
static int fail(int fd,int reason){if(fd>=0)close(fd);fprintf(stderr,"%d\n",reason);return 1;}
static BOOL readInfo(int fd,unsigned char out[32],BOOL *present){
 memset(out,0,32);ssize_t n=fgetxattr(fd,attr,out,32,0,0);
 if(n==32){*present=YES;return YES;}if(n<0&&errno==ENOATTR){*present=NO;return YES;}return NO;
}
static BOOL getHidden(NSURL *url,BOOL *hidden){NSError *error=nil;NSNumber *value=nil;[url removeAllCachedResourceValues];if(![url getResourceValue:&value forKey:NSURLHasHiddenExtensionKey error:&error]||!value)return NO;*hidden=[value boolValue];return YES;}
static BOOL setHidden(NSURL *url,BOOL hidden){NSError *error=nil;BOOL result=[url setResourceValue:@(hidden) forKey:NSURLHasHiddenExtensionKey error:&error];[url removeAllCachedResourceValues];return result;}
static BOOL calibrate(unsigned *index,unsigned char *mask){
 NSString *template=[NSTemporaryDirectory() stringByAppendingPathComponent:@"hazel-hidden-XXXXXX"];char *temporary=strdup(template.fileSystemRepresentation);if(!temporary)return NO;
 char *directory=mkdtemp(temporary);if(!directory){free(temporary);return NO;}
 NSString *file=[[NSString stringWithUTF8String:directory] stringByAppendingPathComponent:@"probe.txt"];const char *filename=file.fileSystemRepresentation;
 int fd=open(filename,O_CREAT|O_EXCL|O_RDWR|O_NOFOLLOW|O_CLOEXEC,0600);BOOL ok=NO;
 if(fd>=0){
  NSURL *url=[NSURL fileURLWithPath:file];unsigned char a[32],b[32],c[32];BOOL p,q,r,first,second,third;
  if(setHidden(url,NO)&&getHidden(url,&first)&&!first&&readInfo(fd,a,&p)&&setHidden(url,YES)&&getHidden(url,&second)&&second&&readInfo(fd,b,&q)&&setHidden(url,NO)&&getHidden(url,&third)&&!third&&readInfo(fd,c,&r)&&!memcmp(a,c,32)){
   unsigned matches=0,j=0;unsigned char bit=0;
   for(unsigned i=0;i<32;i++){unsigned char d=a[i]^b[i];if(d){if((d&(d-1))||(a[i]&d)||!(b[i]&d)){matches=99;break;}matches++;j=i;bit=d;}}
   if(matches==1){*index=j;*mask=bit;ok=YES;}
  }
  close(fd);if(unlink(filename)!=0)ok=NO;
 }
 if(rmdir(directory)!=0)ok=NO;free(temporary);return ok;
}
static BOOL sameTarget(struct stat a,struct stat b){return a.st_dev==b.st_dev&&a.st_ino==b.st_ino&&a.st_size==b.st_size&&a.st_mode==b.st_mode&&a.st_uid==b.st_uid&&a.st_nlink==1&&b.st_nlink==1&&a.st_mtimespec.tv_sec==b.st_mtimespec.tv_sec&&a.st_mtimespec.tv_nsec==b.st_mtimespec.tv_nsec;}
static BOOL zeroInfo(const unsigned char data[32]){for(int i=0;i<32;i++)if(data[i])return NO;return YES;}
int main(int argc,const char *argv[]){
 @autoreleasepool {
  if((argc!=9&&argc!=12)||argv[2][0]!='/')return fail(-1,1);
  BOOL writing=!strcmp(argv[1],"set");if((writing&&argc!=12)||(!writing&&(argc!=9||strcmp(argv[1],"get"))))return fail(-1,2);
  char *end;errno=0;uint64_t dev=strtoull(argv[3],&end,10);if(errno||*end)return fail(-1,3);
  errno=0;uint64_t ino=strtoull(argv[4],&end,10);if(errno||*end||!ino)return fail(-1,4);
  errno=0;long long size=strtoll(argv[5],&end,10);if(errno||*end||size<0)return fail(-1,18);
  errno=0;long long mtime=strtoll(argv[6],&end,10);if(errno||*end)return fail(-1,19);
  errno=0;long long ctime=strtoll(argv[7],&end,10);if(errno||*end)return fail(-1,20);
  errno=0;unsigned long mode=strtoul(argv[8],&end,10);if(errno||*end||mode>0xffff)return fail(-1,21);
  unsigned index=0;unsigned char mask=0;if(!calibrate(&index,&mask))return fail(-1,5);
  int fd=open(argv[2],(writing?O_RDWR:O_RDONLY)|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);if(fd<0)return fail(-1,6);
  if(flock(fd,LOCK_EX|LOCK_NB)!=0)return fail(fd,7);
  struct stat before,visible;if(fstat(fd,&before)||lstat(argv[2],&visible)||!sameTarget(before,visible)||!S_ISREG(before.st_mode)||before.st_uid!=geteuid()||(uint64_t)before.st_dev!=dev||(uint64_t)before.st_ino!=ino)return fail(fd,8);
  if(before.st_size!=size||before.st_mode!=mode||(__int128)before.st_mtimespec.tv_sec*1000000000+before.st_mtimespec.tv_nsec!=mtime||(__int128)before.st_ctimespec.tv_sec*1000000000+before.st_ctimespec.tv_nsec!=ctime)return fail(fd,22);
  unsigned char data[32],check[32];BOOL present,actual;
  NSURL *url=[NSURL fileURLWithFileSystemRepresentation:argv[2] isDirectory:NO relativeToURL:nil];
  if(!readInfo(fd,data,&present)||!getHidden(url,&actual)||actual!=((data[index]&mask)!=0))return fail(fd,9);
  BOOL prior=actual,wasPresent=present;
  if(writing){
   if((strcmp(argv[9],"0")&&strcmp(argv[9],"1"))||(strcmp(argv[10],"0")&&strcmp(argv[10],"1"))||(strcmp(argv[11],"0")&&strcmp(argv[11],"1")))return fail(fd,10);
   BOOL expected=!strcmp(argv[9],"1"),desired=!strcmp(argv[10],"1"),restoreAbsent=!strcmp(argv[11],"1");
   if(expected!=prior||(restoreAbsent&&desired))return fail(fd,11);
   struct stat current;BOOL p;if(fstat(fd,&current)||!sameTarget(before,current)||before.st_ctimespec.tv_sec!=current.st_ctimespec.tv_sec||before.st_ctimespec.tv_nsec!=current.st_ctimespec.tv_nsec||!readInfo(fd,check,&p)||p!=present||memcmp(data,check,32))return fail(fd,12);
   if(prior!=desired){data[index]=(unsigned char)(desired?(data[index]|mask):(data[index]&~mask));
    if(restoreAbsent){if(!zeroInfo(data)||!present||fremovexattr(fd,attr,0)!=0)return fail(fd,13);}
    else if(fsetxattr(fd,attr,data,32,0,present?XATTR_REPLACE:XATTR_CREATE)!=0)return fail(fd,14);
    if(fsync(fd)!=0)return fail(fd,15);
   }
   BOOL afterPresent;if(!readInfo(fd,check,&afterPresent)||memcmp(data,check,32)||(restoreAbsent&&afterPresent)||!getHidden(url,&actual)||actual!=desired)return fail(fd,16);
   present=afterPresent;
  }
  struct stat after;if(fstat(fd,&after)||lstat(argv[2],&visible)||!sameTarget(before,after)||!sameTarget(before,visible))return fail(fd,17);
  printf("%d|%d|%d|%d\n",prior?1:0,actual?1:0,wasPresent?1:0,present?1:0);close(fd);return 0;
 }
}
