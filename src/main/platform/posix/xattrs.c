#define _DARWIN_C_SOURCE 1
#define _GNU_SOURCE 1
#include <sys/types.h>
#include <sys/stat.h>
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
int main(int argc,char **argv){
 if(argc<3||argv[2][0]!='/')return result(-1,EINVAL);
 int fd=open(argv[2],O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);if(fd<0)return result(-1,errno);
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
