#ifdef __APPLE__
#define _DARWIN_C_SOURCE 1
#else
#define _GNU_SOURCE
#include <linux/fs.h>
#include <sys/syscall.h>
#endif
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
static int exclusive_rename(int from,const char *source,int to,const char *target) {
#ifdef __APPLE__
    return renameatx_np(from,source,to,target,RENAME_EXCL);
#else
    return (int)syscall(SYS_renameat2,from,source,to,target,RENAME_NOREPLACE);
#endif
}
static int matches(const struct stat *s,const char *device,const char *inode) {
    char a[32],b[32];
    snprintf(a,sizeof(a),"%ju",(uintmax_t)s->st_dev);
    snprintf(b,sizeof(b),"%ju",(uintmax_t)s->st_ino);
    return !strcmp(a,device)&&!strcmp(b,inode);
}
static int name_ok(const char *s){return *s && strcmp(s,".") && strcmp(s,"..") && !strchr(s,'/');}
static int open_bound(const char *directory,char **argv,int start,int end) {
    if(end-start<3||(end-start)%3||strcmp(argv[start],"/")||directory[0]!='/')return -1;
    int fd=open("/",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    struct stat st;
    if(fd<0)return -1;
    if(fstat(fd,&st)||!matches(&st,argv[start+1],argv[start+2])){close(fd);return -1;}
    const char *cursor=directory+1;
    for(int i=start+3;i<end;i+=3){
        const char *name=argv[i];size_t n=strlen(name);
        if(!name_ok(name)||strncmp(cursor,name,n)||!(cursor[n]=='/'||cursor[n]=='\0')){close(fd);return -1;}
        cursor+=n;if(*cursor=='/')cursor++;
        int next=openat(fd,name,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
        close(fd);fd=next;
        if(fd<0)return -1;
        if(fstat(fd,&st)||!matches(&st,argv[i+1],argv[i+2])){close(fd);return -1;}
    }
    if(*cursor){close(fd);return -1;}
    return fd;
}
int main(int argc,char **argv){
    if(argc<11||!name_ok(argv[2])||!name_ok(argv[6]))return 2;
    int directory=argc>11&&!strcmp(argv[11],"--directory-both");
    int both=argc>11&&(!strcmp(argv[11],"--both")||directory),separator=0;
    if(both){
        for(int i=12;i<argc;i++)if(!strcmp(argv[i],"--target")){separator=i;break;}
        if(!separator)return 2;
    }else if(argc>11&&strcmp(argv[1],argv[5]))return 2;
    int from=argc==11?open(argv[1],O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC):open_bound(argv[1],argv,both?12:11,both?separator:argc);
    if(from<0)return 3;
    int to=argc==11?open(argv[5],O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC):both?open_bound(argv[5],argv,separator+1,argc):fcntl(from,F_DUPFD_CLOEXEC,0);
    if(to<0){close(from);return 3;}
    struct stat a,b,source,after,opened;
    int code=0,object=-1;
    if(fstat(from,&a)||fstat(to,&b)||!matches(&a,argv[3],argv[4])||!matches(&b,argv[7],argv[8])||a.st_dev!=b.st_dev)code=4;
    else if(fstatat(from,argv[2],&source,AT_SYMLINK_NOFOLLOW)||!(directory?S_ISDIR(source.st_mode):S_ISREG(source.st_mode)&&source.st_nlink==1)||!matches(&source,argv[9],argv[10]))code=5;
    else if(directory&&((object=openat(from,argv[2],O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC))<0||fstat(object,&opened)||!matches(&opened,argv[9],argv[10])))code=5;
    else if(exclusive_rename(from,argv[2],to,argv[6])){fprintf(stderr,"%d\n",errno);code=6;}
    else if(fstatat(to,argv[6],&after,AT_SYMLINK_NOFOLLOW)||!matches(&after,argv[9],argv[10])||(directory&&(!S_ISDIR(after.st_mode)||fstat(object,&opened)||!matches(&opened,argv[9],argv[10])))||fsync(from)||fsync(to))code=7;
    if(object>=0){close(object);}
    close(to);close(from);return code;
}
