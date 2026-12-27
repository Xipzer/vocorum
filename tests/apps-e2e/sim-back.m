// Starts an app in the iOS Simulator as iOS does for a push that shows nothing: in the back, on no screen. simctl has no word for it.
//
//   clang -fobjc-arc -framework Foundation sim-back.m -o sim-back && ./sim-back <device> <bundle id> [NAME=value ...]
#import <Foundation/Foundation.h>
#import <dlfcn.h>

@interface NSObject (CoreSimulator)
+ (id)sharedServiceContextForDeveloperDir:(NSString *)dir error:(NSError **)error;
- (id)defaultDeviceSetWithError:(NSError **)error;
- (NSDictionary *)devicesByUDID;
- (int)launchApplicationWithID:(NSString *)bundle options:(NSDictionary *)options error:(NSError **)error;
@end

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc < 3) return 2;
    dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator", RTLD_NOW);
    NSMutableDictionary *names = [NSMutableDictionary dictionary];
    for (int i = 3; i < argc; i++) {
      NSString *one = @(argv[i]);
      NSRange is = [one rangeOfString:@"="];
      if (is.location != NSNotFound) names[[one substringToIndex:is.location]] = [one substringFromIndex:is.location + 1];
    }
    NSError *error = nil;
    NSString *dir = NSProcessInfo.processInfo.environment[@"DEVELOPER_DIR"] ?: @"/Applications/Xcode.app/Contents/Developer";
    id set = [[NSClassFromString(@"SimServiceContext") sharedServiceContextForDeveloperDir:dir error:&error] defaultDeviceSetWithError:&error];
    id device = [set devicesByUDID][[[NSUUID alloc] initWithUUIDString:@(argv[1])]];
    int pid = device ? [device launchApplicationWithID:@(argv[2]) options:@{@"activate_suspended": @YES, @"environment": names} error:&error] : -1;
    if (pid <= 0) return fprintf(stderr, "not started: %s\n", error.description.UTF8String ?: "no such device"), 1;
    printf("%d\n", pid);
  }
  return 0;
}
