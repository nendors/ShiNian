// Public UniformTypeIdentifiers registration lookup. The helper never
// receives a file path and never opens, reads or executes a source file.
#import <Foundation/Foundation.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <stdio.h>
#include <string.h>
static BOOL token(const char *v,size_t max,BOOL dot){
 size_t n=strlen(v);if(!n||n>max)return NO;
 for(size_t i=0;i<n;i++){unsigned char c=(unsigned char)v[i];if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||(i>0&&(c=='-'||(dot&&c=='.')))))return NO;}
 return YES;
}
static int fail(int n){fprintf(stderr,"%d\n",n);return 1;}
int main(int argc,const char *argv[]){
 @autoreleasepool{
  if(argc!=4||!token(argv[1],64,NO)||!token(argv[2],160,YES)||(strcmp(argv[3],"exact")&&strcmp(argv[3],"conforms")))return fail(1);
  NSString *ext=[NSString stringWithUTF8String:argv[1]],*identifier=[NSString stringWithUTF8String:argv[2]];
  if(!ext||!identifier)return fail(2);
  UTType *actual=[UTType typeWithFilenameExtension:ext],*requested=[UTType typeWithIdentifier:identifier];
  if(!actual||!requested||![actual isDeclared]||![requested isDeclared]||[actual isDynamic]||[requested isDynamic])return fail(3);
  const char *observed=actual.identifier.UTF8String;if(!observed||!token(observed,160,YES))return fail(4);
  BOOL match=!strcmp(argv[3],"exact")?[actual.identifier isEqualToString:requested.identifier]:[actual conformsToType:requested];
  printf("%s|%d\n",observed,match?1:0);return 0;
 }
}
