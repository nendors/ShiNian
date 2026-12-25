// Native Automator framework; input is the verified current archived file URL.
// Output is summarized, never print workflow output or error details.
#import <Foundation/Foundation.h>
#import <Automator/Automator.h>
#include <stdio.h>
#include <string.h>
int main(int argc,const char *argv[]){
 @autoreleasepool {
  if(argc!=3||argv[1][0]!='/'||argv[2][0]!='/')return 2;
  NSString *workflowPath=[[NSFileManager defaultManager] stringWithFileSystemRepresentation:argv[1] length:strlen(argv[1])];
  NSString *inputPath=[[NSFileManager defaultManager] stringWithFileSystemRepresentation:argv[2] length:strlen(argv[2])];
  BOOL workflowDir=NO,inputDir=NO;NSFileManager *fm=[NSFileManager defaultManager];
  if(![fm fileExistsAtPath:workflowPath isDirectory:&workflowDir]||![fm fileExistsAtPath:inputPath isDirectory:&inputDir])return 2;
  NSURL *workflow=[NSURL fileURLWithPath:workflowPath isDirectory:workflowDir];
  NSURL *input=[NSURL fileURLWithPath:inputPath isDirectory:inputDir];NSError *error=nil;
  id output=[AMWorkflow runWorkflowAtURL:workflow withInput:@[input] error:&error];
  if(error)return 3;
  if([output isKindOfClass:[NSArray class]])printf("ok|%lu\n",(unsigned long)[(NSArray *)output count]);else printf("ok|%d\n",output&&output!=[NSNull null]?1:0);
  return 0;
 }
}
