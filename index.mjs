// Magpie's Bun host loads this module and asks for the page service. The
// service lives in this host process and stops with the plugin.
import { startService } from "./service.mjs"

let started = null

export default {
  id: "magpie-daily-checkin",
  server: async (input, options = {}) => {
    if (!started) {
      started = startService({
        port: Number(options?.port),
        dataDir: options?.dataDir,
        configDir: input?.directory,
      }).catch((error) => {
        started = null
        throw error
      })
    }
    await started
    return {}
  },
}
