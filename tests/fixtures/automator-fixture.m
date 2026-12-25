// Create a real system Automator workflow consisting of the installed
// Run AppleScript action's original pass-through program. Synthetic data only.
#import <Foundation/Foundation.h>
#import <Automator/Automator.h>
int main(int argc,const char *argv[]){
 @autoreleasepool {
  if(argc!=2||argv[1][0]!='/')return 2;
  NSError *error=nil;NSURL *actionURL=[NSURL fileURLWithPath:@"/System/Library/Automator/Run AppleScript.action" isDirectory:YES];
  AMAction *action=[[AMAction alloc] initWithContentsOfURL:actionURL error:&error];if(!action||error)return 3;
  if([action isKindOfClass:[AMBundleAction class]]){
   NSMutableDictionary *params=[(AMBundleAction *)action parameters];
   if([params isKindOfClass:[NSMutableDictionary class]]&&params[@"source"])params[@"source"]=@"on run {input, parameters}\nreturn input\nend run";
  }
  AMWorkflow *workflow=[[AMWorkflow alloc] init];[workflow addAction:action];
  NSURL *target=[NSURL fileURLWithFileSystemRepresentation:argv[1] isDirectory:YES relativeToURL:nil];
  if(![workflow writeToURL:target error:&error]||error)return 4;
  return 0;
 }
}
