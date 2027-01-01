// Served only by `pnpm dev` and `pnpm preview`, ahead of the app. Gives the page
// the same core the desktop app has. Each browser profile gets its own database.
(() => {
  const KEY = "voidsteps-browser-db";
  let db = localStorage.getItem(KEY);
  if (!db) localStorage.setItem(KEY, (db = crypto.randomUUID()));
  const ask = async (path, body) => {
    const response = await fetch(`/__core/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ db, ...body }),
    });
    const answer = await response.json();
    if (answer.error) throw answer.error;
    return answer;
  };
  globalThis.__voidstepsCore = {
    call: (name, args) => ask("call", { name, args }),
    onOutsideChange: (notify) => {
      setInterval(async () => {
        const { tables } = await ask("changes", {}).catch(() => ({ tables: [] }));
        if (tables.length) notify(tables);
      }, 1000);
    },
  };
})();
