/** Format arguments for the service host's POSIX shell or PowerShell. */
export function shellArgument(value: string) {
  return "'" + value.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''") + "'";
}

// Installer lifecycle scripts get the OS, network and certificate settings they need.
export function installEnvironment(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(path|pathext|systemroot|windir|comspec|tmpdir|temp|tmp|lang|lc_all|https?_proxy|all_proxy|no_proxy|ssl_cert_file|ssl_cert_dir|node_extra_ca_certs)$/i.test(
        key,
      )
    )
      env[key] = value;
  }
  env.HOME = home;
  if (process.platform === 'win32') {
    env.USERPROFILE = home;
    env.LOCALAPPDATA = home;
    env.APPDATA = home;
  }
  return env;
}
