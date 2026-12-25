#define _DARWIN_C_SOURCE 1
#include <sys/types.h>
#include <sys/stat.h>
#include <sys/attr.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <time.h>
static int finish(int fd,int code){if(fd>=0)close(fd);if(code)fprintf(stderr,"%d\n",code);return code?1:0;}
int main(int argc,char **argv){
 if(argc!=5||argv[1][0]!='/')return finish(-1,EINVAL);
 char *end;
 errno=0;long long ms=strtoll(argv[2],&end,10);if(errno||*end||ms<-2208988800000LL||ms>253402300799999LL)return finish(-1,EINVAL);
 errno=0;unsigned long long dev=strtoull(argv[3],&end,10);if(errno||*end)return finish(-1,EINVAL);
 errno=0;unsigned long long ino=strtoull(argv[4],&end,10);if(errno||*end||!ino)return finish(-1,EINVAL);
 int fd=open(argv[1],O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);if(fd<0)return finish(-1,errno);
 struct stat st;if(fstat(fd,&st)!=0)return finish(fd,errno);
 if((!S_ISREG(st.st_mode)&&!S_ISDIR(st.st_mode))||(uint64_t)st.st_dev!=dev||(uint64_t)st.st_ino!=ino)return finish(fd,EAGAIN);
 struct timespec ts={0};long long secs=ms/1000,rem=ms%1000;if(rem<0){secs--;rem+=1000;}ts.tv_sec=(time_t)secs;ts.tv_nsec=(long)rem*1000000L;
 struct attrlist list={0};list.bitmapcount=ATTR_BIT_MAP_COUNT;list.commonattr=ATTR_CMN_CRTIME;
 if(fsetattrlist(fd,&list,&ts,sizeof(ts),0)!=0)return finish(fd,errno);
 if(fstat(fd,&st)!=0)return finish(fd,errno);
 if(st.st_birthtimespec.tv_sec!=ts.tv_sec||st.st_birthtimespec.tv_nsec/1000000L!=ts.tv_nsec/1000000L)return finish(fd,EIO);
 return finish(fd,0);
}
