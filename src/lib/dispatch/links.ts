export function dispatchLink(from: string, to: string, options?: { job?: string; filter?: string }) {
  const params = new URLSearchParams({ view: "range", from, to });
  if (options?.job) params.set("job", options.job);
  if (options?.filter) params.set("filter", options.filter);
  return "/admin/dispatch?" + params.toString() + (options?.job ? "#dispatch-editor" : "");
}
