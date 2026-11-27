return function(trace, mt)
  do
    local guard <close> = setmetatable({}, mt)
    trace[1] = function() return guard end
  end
  return #trace
end
