#define _DARWIN_C_SOURCE 1
#define _GNU_SOURCE 1
#include <sys/types.h>
#include <sys/stat.h>
#include <sys/file.h>
#ifdef __APPLE__
#include <sys/mount.h>
#else
#include <sys/vfs.h>
#endif
#include <stdint.h>
#include <sys/xattr.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define MAX_LIST 65536
#define MAX_VALUE (32 * 1024 * 1024)
#ifdef __APPLE__
#define LIST(fd,b,n) flistxattr(fd,b,n,0)
#define GET(fd,k,b,n) fgetxattr(fd,k,b,n,0,0)
#define SET(fd,k,b,n) fsetxattr(fd,k,b,n,0,XATTR_CREATE)
#else
#define LIST(fd,b,n) flistxattr(fd,b,n)
#define GET(fd,k,b,n) fgetxattr(fd,k,b,n)
#define SET(fd,k,b,n) fsetxattr(fd,k,b,n,XATTR_CREATE)
#endif
static int result(int fd,int code){if(fd>=0)close(fd);if(code)fprintf(stderr,"%d\n",code);return code?1:0;}
static int hexval(char c){if(c>='0'&&c<='9')return c-'0';if(c>='a'&&c<='f')return c-'a'+10;return -1;}
static int decode(const char *text,char *out){
 size_t n=strlen(text);if(!n||n>510||n%2)return 0;
 for(size_t i=0;i<n;i+=2){int a=hexval(text[i]),b=hexval(text[i+1]);if(a<0||b<0||!(a||b))return 0;out[i/2]=(char)(a*16+b);}
 out[n/2]=0;return 1;
}
#ifdef __APPLE__
// Separate owner-only Finder mutation primitive. The generic SET above
// remains create-only. Caller supplies exact previous and desired bytes via
// stdin (not argv/output) and must keep a durable recovery transaction.
#define FINDER_LIMIT 65536
static int read_exact_attr(int fd,const char *name,const unsigned char *expected,long len){
 unsigned char *buffer=malloc(FINDER_LIMIT);if(!buffer)return ENOMEM;
 ssize_t n=GET(fd,name,buffer,FINDER_LIMIT);int code;
 if(n<0)code=(errno==ENOATTR&&len==-1)?0:errno;
 else code=len<0||n!=len||(n&&memcmp(buffer,expected,(size_t)n))?EAGAIN:0;
 free(buffer);return code;
}
static int same_file(struct stat a,struct stat b,int strict){
 return a.st_dev==b.st_dev&&a.st_ino==b.st_ino&&a.st_size==b.st_size&&a.st_mode==b.st_mode&&a.st_uid==b.st_uid&&a.st_nlink==1&&b.st_nlink==1&&a.st_mtimespec.tv_sec==b.st_mtimespec.tv_sec&&a.st_mtimespec.tv_nsec==b.st_mtimespec.tv_nsec&&(!strict||(a.st_ctimespec.tv_sec==b.st_ctimespec.tv_sec&&a.st_ctimespec.tv_nsec==b.st_ctimespec.tv_nsec));
}
static int finder_cas(int fd,int argc,char **argv,const char *name){
 if(argc!=12||(strcmp(name,"com.apple.metadata:_kMDItemUserTags")&&strcmp(name,"com.apple.metadata:kMDItemFinderComment")))return result(fd,EINVAL);
 char *end;errno=0;uint64_t dev=strtoull(argv[4],&end,10);if(errno||*end)return result(fd,EINVAL);
 errno=0;uint64_t ino=strtoull(argv[5],&end,10);if(errno||*end||!ino)return result(fd,EINVAL);
 errno=0;long long size=strtoll(argv[6],&end,10);if(errno||*end||size<0)return result(fd,EINVAL);
 errno=0;long long mt=strtoll(argv[7],&end,10);if(errno||*end)return result(fd,EINVAL);
 errno=0;long long ct=strtoll(argv[8],&end,10);if(errno||*end)return result(fd,EINVAL);
 errno=0;unsigned long mode=strtoul(argv[9],&end,10);if(errno||*end||mode>0xffff)return result(fd,EINVAL);
 errno=0;long oldlen=strtol(argv[10],&end,10);if(errno||*end||oldlen < -1||oldlen>FINDER_LIMIT)return result(fd,EINVAL);
 errno=0;long newlen=strtol(argv[11],&end,10);if(errno||*end||newlen < -1||newlen>FINDER_LIMIT||(oldlen==-1&&newlen==-1))return result(fd,EINVAL);
 if(flock(fd,LOCK_EX|LOCK_NB)!=0)return result(fd,errno);
 struct stat st,visible,check;
 if(fstat(fd,&st)||lstat(argv[2],&visible)||!same_file(st,visible,1)||!S_ISREG(st.st_mode)||st.st_uid!=geteuid()||(uint64_t)st.st_dev!=dev||(uint64_t)st.st_ino!=ino||st.st_size!=size||st.st_mode!=mode||(__int128)st.st_mtimespec.tv_sec*1000000000+st.st_mtimespec.tv_nsec!=mt||(__int128)st.st_ctimespec.tv_sec*1000000000+st.st_ctimespec.tv_nsec!=ct)return result(fd,EAGAIN);
 size_t oldn=oldlen<0?0:(size_t)oldlen,newn=newlen<0?0:(size_t)newlen;
 unsigned char *buf=malloc(oldn+newn+1);if(!buf)return result(fd,ENOMEM);
 int code=0;if(fread(buf,1,oldn+newn,stdin)!=oldn+newn||fgetc(stdin)!=EOF)code=EIO;
 if(!code)code=read_exact_attr(fd,name,buf,oldlen);
 if(!code&&(fstat(fd,&check)||lstat(argv[2],&visible)||!same_file(st,check,1)||!same_file(st,visible,1)))code=EAGAIN;
 if(!code)code=read_exact_attr(fd,name,buf,oldlen);
 if(!code){
  if(newlen<0){if(fremovexattr(fd,name,0)!=0)code=errno;}
  else if(fsetxattr(fd,name,buf+oldn,newn,0,oldlen<0?XATTR_CREATE:XATTR_REPLACE)!=0)code=errno;
 }
 if(!code&&fsync(fd)!=0)code=errno;
 if(!code)code=read_exact_attr(fd,name,buf+oldn,newlen);
 if(!code&&(fstat(fd,&check)||lstat(argv[2],&visible)||!same_file(st,check,0)||!same_file(check,visible,1)))code=EAGAIN;
 free(buf);if(!code&&fputs("OK\n",stdout)==EOF)code=EIO;return result(fd,code);
}
#endif
// Local filesystem probe. An exclusive advisory lock is attempted only
// momentarily and only on an explicitly selected ordinary file; no bytes
// read or written. It cannot establish whether non-cooperating apps are open.
#ifdef __APPLE__
#define MTIME(st) (st).st_mtimespec
#define CTIME(st) (st).st_ctimespec
#else
#define MTIME(st) (st).st_mtim
#define CTIME(st) (st).st_ctim
#endif
static int lock_file_content_equal(struct stat a,struct stat b){
 return S_ISREG(a.st_mode)&&S_ISREG(b.st_mode)&&a.st_dev==b.st_dev&&a.st_ino==b.st_ino&&a.st_size==b.st_size&&a.st_mode==b.st_mode&&a.st_uid==b.st_uid&&a.st_gid==b.st_gid&&a.st_nlink==b.st_nlink&&MTIME(a).tv_sec==MTIME(b).tv_sec&&MTIME(a).tv_nsec==MTIME(b).tv_nsec;
}
static int lock_file_equal(struct stat a,struct stat b){return lock_file_content_equal(a,b)&&CTIME(a).tv_sec==CTIME(b).tv_sec&&CTIME(a).tv_nsec==CTIME(b).tv_nsec;}
static int local_lock_fs(const char *file){
 struct statfs fs;if(statfs(file,&fs)!=0)return 0;
#ifdef __APPLE__
 return (fs.f_flags&MNT_LOCAL)!=0;
#else
 // Known local filesystems only, including our container's overlayfs.
 const unsigned long kind=(unsigned long)fs.f_type;
 return kind==0xEF53UL||kind==0x58465342UL||kind==0x9123683EUL||kind==0x01021994UL||kind==0x794c7630UL||kind==0xF2F52010UL||kind==0x2FC12FC1UL;
#endif
}
static int lock_probe(int argc,char **argv){
 int writing=!strcmp(argv[1],"immutable-cas");if(argc!=(writing?10:8))return result(-1,EINVAL);
 char *end;errno=0;uint64_t dev=strtoull(argv[3],&end,10);if(errno||*end)return result(-1,EINVAL);
 errno=0;uint64_t ino=strtoull(argv[4],&end,10);if(errno||*end||!ino)return result(-1,EINVAL);
 errno=0;long long size=strtoll(argv[5],&end,10);if(errno||*end||size<0)return result(-1,EINVAL);
 errno=0;long long mt=strtoll(argv[6],&end,10);if(errno||*end)return result(-1,EINVAL);
 errno=0;long long ct=strtoll(argv[7],&end,10);if(errno||*end)return result(-1,EINVAL);
 struct stat before,visible,after;if(lstat(argv[2],&before)!=0||!S_ISREG(before.st_mode)||(uint64_t)before.st_dev!=dev||(uint64_t)before.st_ino!=ino||before.st_size!=size||(__int128)MTIME(before).tv_sec*1000000000+MTIME(before).tv_nsec!=mt||(__int128)CTIME(before).tv_sec*1000000000+CTIME(before).tv_nsec!=ct||!local_lock_fs(argv[2]))return result(-1,EAGAIN);
#ifdef __APPLE__
#ifdef SF_DATALESS
 if(before.st_flags&SF_DATALESS)return result(-1,EINVAL);
#endif
 if(!strcmp(argv[1],"immutable")){
  if(lstat(argv[2],&visible)!=0||!lock_file_equal(before,visible)||before.st_flags!=visible.st_flags)return result(-1,EAGAIN);
  if(printf("%d\n",(before.st_flags&(UF_IMMUTABLE|SF_IMMUTABLE))?1:0)<0)return result(-1,EIO);
  return result(-1,0);
 }
 if(writing||!strcmp(argv[1],"immutable-owner")){
  // Only the current owner's single-link ordinary file, never system
  // immutable/append-only flags, never a symlink or provider placeholder.
  // CAS operates through a pinned fd. All unrelated BSD flags are preserved.
  if(before.st_uid!=geteuid()||before.st_nlink!=1||(before.st_flags&(SF_IMMUTABLE|UF_APPEND|SF_APPEND)))return result(-1,EPERM);
  int old=(before.st_flags&UF_IMMUTABLE)?1:0;
  if(!writing){
   if(lstat(argv[2],&visible)!=0||!lock_file_equal(before,visible)||before.st_flags!=visible.st_flags)return result(-1,EAGAIN);
   if(printf("%d\n",old)<0)return result(-1,EIO);
   return result(-1,0);
  }
  if((strcmp(argv[8],"0")&&strcmp(argv[8],"1"))||(strcmp(argv[9],"0")&&strcmp(argv[9],"1"))||old!=(argv[8][0]=='1'))return result(-1,EAGAIN);
  int desired=argv[9][0]=='1',fd=open(argv[2],O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);if(fd<0)return result(-1,errno);
  if(flock(fd,LOCK_EX|LOCK_NB)!=0)return result(fd,errno);
  if(fstat(fd,&after)||lstat(argv[2],&visible)||!lock_file_equal(before,after)||!lock_file_equal(before,visible)||before.st_flags!=after.st_flags||before.st_flags!=visible.st_flags)return result(fd,EAGAIN);
  unsigned int requested=desired?(before.st_flags|UF_IMMUTABLE):(before.st_flags&~UF_IMMUTABLE);
  if(requested!=before.st_flags&&fchflags(fd,requested)!=0)return result(fd,errno);
  if(fstat(fd,&after)||lstat(argv[2],&visible)||!lock_file_content_equal(before,after)||!lock_file_equal(after,visible)||after.st_flags!=requested||visible.st_flags!=requested)return result(fd,EAGAIN);
  if(printf("%d|%d\n",old,desired)<0)return result(fd,EIO);
  return result(fd,0);
 }
#else
 if(!strcmp(argv[1],"immutable")||!strcmp(argv[1],"immutable-owner")||writing)return result(-1,ENOTSUP);
#endif
 int fd=open(argv[2],O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);if(fd<0)return result(-1,errno);
 if(fstat(fd,&after)!=0||!lock_file_equal(before,after))return result(fd,EAGAIN);
 int state=0;if(flock(fd,LOCK_EX|LOCK_NB)!=0){if(errno!=EWOULDBLOCK&&errno!=EAGAIN)return result(fd,errno);state=1;}
 if(fstat(fd,&after)!=0||lstat(argv[2],&visible)!=0||!lock_file_equal(before,after)||!lock_file_equal(before,visible))return result(fd,EAGAIN);
 if(printf("%d\n",state)<0)return result(fd,EIO);
 return result(fd,0);
}
int main(int argc,char **argv){
 if(argc<3||argv[2][0]!='/')return result(-1,EINVAL);
 if(!strcmp(argv[1],"lock-probe")||!strcmp(argv[1],"immutable")||!strcmp(argv[1],"immutable-owner")||!strcmp(argv[1],"immutable-cas"))return lock_probe(argc,argv);
 int opening=O_RDONLY;
#ifdef __APPLE__
 if(!strcmp(argv[1],"finder-cas"))opening=O_RDWR;
#endif
 int fd=open(argv[2],opening|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);if(fd<0)return result(-1,errno);
 struct stat st;if(fstat(fd,&st)!=0)return result(fd,errno);if(!S_ISREG(st.st_mode)&&!S_ISDIR(st.st_mode))return result(fd,EINVAL);
 if(!strcmp(argv[1],"list")&&argc==3){
  ssize_t n=LIST(fd,NULL,0);if(n<0&&(errno==ENOTSUP||errno==EOPNOTSUPP))return result(fd,0);
  if(n<0)return result(fd,errno);
  if(n>MAX_LIST)return result(fd,EOVERFLOW);
  if(!n)return result(fd,0);
  char *data=malloc((size_t)n);if(!data)return result(fd,ENOMEM);ssize_t actual=LIST(fd,data,(size_t)n);int code=actual<0?errno:actual!=n?EAGAIN:0;
  if(!code&&fwrite(data,1,(size_t)n,stdout)!=(size_t)n)code=EIO;
  free(data);return result(fd,code);
 }
 char name[256];if(argc<4||!decode(argv[3],name))return result(fd,EINVAL);
 #ifdef __APPLE__
 if(!strcmp(argv[1],"finder-cas"))return finder_cas(fd,argc,argv,name);
 #endif
 if(!strcmp(argv[1],"get")&&argc==4){
  ssize_t n=GET(fd,name,NULL,0);if(n<0)return result(fd,errno);if(n>MAX_VALUE)return result(fd,EOVERFLOW);
  char *data=malloc(n?(size_t)n:1);if(!data)return result(fd,ENOMEM);ssize_t actual=GET(fd,name,data,(size_t)n);int code=actual<0?errno:actual!=n?EAGAIN:0;
  if(!code&&n&&fwrite(data,1,(size_t)n,stdout)!=(size_t)n)code=EIO;
  free(data);return result(fd,code);
 }
 if(!strcmp(argv[1],"set")&&argc==5){
  char *end;errno=0;long n=strtol(argv[4],&end,10);if(errno||*end||n<0||n>MAX_VALUE)return result(fd,EINVAL);
  char *data=malloc(n?(size_t)n:1);if(!data)return result(fd,ENOMEM);
  if((n&&fread(data,1,(size_t)n,stdin)!=(size_t)n)||fgetc(stdin)!=EOF){free(data);return result(fd,EIO);}
  int code=SET(fd,name,data,(size_t)n)==0?0:errno;free(data);
  if(!code&&S_ISREG(st.st_mode)&&fsync(fd)!=0)code=errno;
  return result(fd,code);
 }
 return result(fd,EINVAL);
}
