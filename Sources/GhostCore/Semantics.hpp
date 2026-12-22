#pragma once
#include "Model.hpp"
#import <Foundation/Foundation.h>
NSDictionary *
functionSemantics(const ghost::Image &, const ghost::Analysis &,
                  const ghost::Function &,
                  const std::map<ghost::U, ghost::Vec<ghost::U>> &,
                  bool includeBestEffort, NSArray *switches, bool typesOnly = false);
