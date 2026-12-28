export function browserLaunchArgs(port, profile, url, focus = false) {
  return [
    `--remote-debugging-port=${Number(port)}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    ...(focus ? [] : ["--start-minimized"]),
    "--new-window",
    url,
  ];
}

export function shouldActivateBrowser(focus) {
  return focus === true;
}

export function powershellLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}
