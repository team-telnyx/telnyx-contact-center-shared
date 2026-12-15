// Scheduling only. The page owns the endpoint token and current SDK state.
setInterval(() => self.postMessage("tick"), 15000);
