__attribute__((objc_root_class))
@interface GhostMetadataFixture
+ (int)sum:(int)x with:(int)y;
@end
@implementation GhostMetadataFixture
+ (int)sum:(int)x with:(int)y { return x + y; }
@end
int main(void) { return [GhostMetadataFixture sum:4 with:5] != 9; }
