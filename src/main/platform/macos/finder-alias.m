#import <Foundation/Foundation.h>
#include <sys/stat.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>

static int failed(NSInteger code){fprintf(stderr,"%ld\n",(long)code);return 1;}
int main(int argc,const char *argv[]){
 @autoreleasepool {
  if(argc!=4||argv[2][0]!='/'||argv[3][0]!='/')return failed(EINVAL);
  struct stat expected,aliasStat;if(lstat(argv[2],&expected)!=0)return failed(errno);
  if(!S_ISREG(expected.st_mode)&&!S_ISDIR(expected.st_mode))return failed(EINVAL);
  NSURL *source=[NSURL fileURLWithFileSystemRepresentation:argv[2] isDirectory:S_ISDIR(expected.st_mode) relativeToURL:nil];
  NSURL *output=[NSURL fileURLWithFileSystemRepresentation:argv[3] isDirectory:NO relativeToURL:nil];
  NSError *error=nil;
  if(!strcmp(argv[1],"create")){
   if(lstat(argv[3],&aliasStat)==0)return failed(EEXIST);
   if(errno!=ENOENT)return failed(errno);
   NSData *bookmark=[source bookmarkDataWithOptions:NSURLBookmarkCreationSuitableForBookmarkFile includingResourceValuesForKeys:nil relativeToURL:nil error:&error];
   if(!bookmark)return failed(error.code);
   // Only a fresh, random private staging directory supplied by the
   // verified rule transaction is accepted by the caller.
   if(![NSURL writeBookmarkData:bookmark toURL:output options:0 error:&error])return failed(error.code);
  }else if(strcmp(argv[1],"verify"))return failed(EINVAL);
  if(lstat(argv[3],&aliasStat)!=0||!S_ISREG(aliasStat.st_mode))return failed(1001);
  NSNumber *isAlias=nil;if(![output getResourceValue:&isAlias forKey:NSURLIsAliasFileKey error:&error]||![isAlias boolValue])return failed(1002);
  NSData *data=[NSURL bookmarkDataWithContentsOfURL:output error:&error];if(!data)return failed(1003);
  BOOL stale=NO;NSURL *resolved=[NSURL URLByResolvingBookmarkData:data options:(NSURLBookmarkResolutionWithoutUI|NSURLBookmarkResolutionWithoutMounting) relativeToURL:nil bookmarkDataIsStale:&stale error:&error];
  // Staleness is advisory: after the temporary hardlink is removed,
  // Foundation may mark a still-resolvable bookmark stale. Never accept
  // a fallback path, changed target identity, or unresolved bookmark.
  if(!resolved||!resolved.isFileURL)return failed(1004);
  struct stat actual,current;if(lstat(resolved.fileSystemRepresentation,&actual)!=0||lstat(argv[2],&current)!=0||
   actual.st_dev!=expected.st_dev||actual.st_ino!=expected.st_ino||current.st_dev!=expected.st_dev||current.st_ino!=expected.st_ino)return failed(1005);
  return 0;
 }
}
