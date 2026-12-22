#pragma once
#import <Foundation/Foundation.h>

namespace ghost::readable {
// A shorter form of the lines of one best-effort body. It reads the finished
// lines only. Each line it returns names the lines it came from, and every
// line it leaves out is listed with a reason. docs/COORDINATION.md has the
// rules it follows and the forms it relies on.
NSDictionary *view(NSDictionary *bestEffort);
} // namespace ghost::readable
