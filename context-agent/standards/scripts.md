# Scripts

- Execute a script through its documented entry point before calling it done. If the sandbox
  blocks a prerequisite, report the group and reason; a stub test does not prove the real check.
- Keep command stderr. Cleanup and summaries must not bury the failed command's diagnostics.
  Exercise the real launcher as well as the script when it can append its own output.
- Test bundling exclusions against repository-built `dist` output. Directory names used
  to trim third-party tests, fixtures, examples, or coverage must not remove workspace modules.
