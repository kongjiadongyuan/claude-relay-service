function setDetachedInterval(callback, delay, ...args) {
  const handle = setInterval(callback, delay, ...args)
  handle?.unref?.()
  return handle
}

module.exports = {
  setDetachedInterval
}
