local function pass(...)
  return ...
end
local function emit(callee, value)
  return "prefix", callee(value)
end
local function tail(callee, ...)
  return callee("prefix", ...)
end
local function relay(run, emitValues, value)
  local first, second = run(emitValues(value))
  return first, second
end
local function take(...)
  local first, second = ...
  return first, second
end
local function makeTable(...)
  return {...}
end
return pass, emit, tail, relay, take, makeTable
