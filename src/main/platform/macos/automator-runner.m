// Native Automator framework; input is the verified current archived file URL.
// Count real completion callbacks and output, never print workflow data/errors.
// A nil/empty return alone cannot prove an action finished.
#import <Foundation/Foundation.h>
#import <Automator/Automator.h>
#include <stdio.h>
#include <string.h>

@interface ShiNianWorkflowObserver : NSObject <AMWorkflowControllerDelegate>
@property(atomic) BOOL finished;
@property(atomic) BOOL failed;
@property(atomic) NSUInteger started;
@property(atomic) NSUInteger completed;
@end
@implementation ShiNianWorkflowObserver
- (void)workflowController:(AMWorkflowController *)controller willRunAction:(AMAction *)action {
 self.started += 1;
}
- (void)workflowController:(AMWorkflowController *)controller didRunAction:(AMAction *)action {
 self.completed += 1;
}
- (void)workflowControllerDidRun:(AMWorkflowController *)controller { self.finished=YES; }
- (void)workflowController:(AMWorkflowController *)controller didError:(NSError *)error { self.failed=YES; }
- (void)workflowControllerWillStop:(AMWorkflowController *)controller { self.failed=YES; }
@end

int main(int argc,const char *argv[]){
 @autoreleasepool {
  if(argc!=3||argv[1][0]!='/'||argv[2][0]!='/')return 2;
  NSString *workflowPath=[[NSFileManager defaultManager] stringWithFileSystemRepresentation:argv[1] length:strlen(argv[1])];
  NSString *inputPath=[[NSFileManager defaultManager] stringWithFileSystemRepresentation:argv[2] length:strlen(argv[2])];
  BOOL workflowDir=NO,inputDir=NO;NSFileManager *fm=[NSFileManager defaultManager];
  if(![fm fileExistsAtPath:workflowPath isDirectory:&workflowDir]||![fm fileExistsAtPath:inputPath isDirectory:&inputDir])return 2;
  NSURL *workflowURL=[NSURL fileURLWithPath:workflowPath isDirectory:workflowDir];
  NSURL *input=[NSURL fileURLWithPath:inputPath isDirectory:inputDir];NSError *error=nil;
  AMWorkflow *workflow=[[AMWorkflow alloc] initWithContentsOfURL:workflowURL error:&error];
  if(error||!workflow||workflow.actions.count==0)return 3;
  workflow.input=@[input];
  AMWorkflowController *controller=[[AMWorkflowController alloc] init];
  ShiNianWorkflowObserver *observer=[[ShiNianWorkflowObserver alloc] init];
  controller.workflow=workflow;controller.delegate=observer;
  if(!controller.canRun)return 3;
  NSTimeInterval deadline=[NSProcessInfo processInfo].systemUptime+58.0;
  [controller run:observer]; // exactly one submission, never retry side effects
  while(!observer.finished&&!observer.failed&&[NSProcessInfo processInfo].systemUptime<deadline){
   [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
  }
  if(observer.failed)return 3;
  if(!observer.finished||observer.started==0||observer.completed==0||observer.completed!=observer.started){
   // Numeric, non-sensitive diagnostic evidence only. Do not report success
   // if the framework returned no completion or only partial callbacks.
   fprintf(stderr,"incomplete|%d|%lu|%lu\n",observer.finished?1:0,(unsigned long)observer.started,(unsigned long)observer.completed);return 4;
  }
  id output=workflow.output;
  NSUInteger count=[output isKindOfClass:[NSArray class]]?[(NSArray *)output count]:(output&&output!=[NSNull null]?1:0);
  printf("ok|%lu|%lu\n",(unsigned long)count,(unsigned long)observer.completed);
  return 0;
 }
}
