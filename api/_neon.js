// Neon の HTTP SQL API を直接呼ぶ最小クライアント。
// Vercel のこのプロジェクトは依存パッケージをインストールしないため、外部ライブラリを使わない。
export function neon(url) {
  const u = new URL(url);
  const endpoint = `https://${u.hostname.replace(/^[^.]+\./, "api.")}/sql`;
  return async (strings, ...values) => {
    const query = strings.reduce(
      (q, s, i) => q + s + (i < values.length ? `$${i + 1}` : ""),
      "",
    );
    // 配列は Postgres の配列の文字（{"a","b"}）に、ほかのオブジェクトは JSON にする
    const pgArray = (a) => `{${a.map((x) => (x == null ? "NULL" : `"${String(x).replace(/["\\]/g, "\\$&")}"`)).join(",")}}`;
    const params = values.map((v) =>
      v == null ? null : Array.isArray(v) ? pgArray(v) : typeof v === "object" ? JSON.stringify(v) : v,
    );
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Neon-Connection-String": url,
        "Neon-Raw-Text-Output": "false",
        "Neon-Array-Mode": "false",
      },
      body: JSON.stringify({ query, params }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`データベース: ${data?.message || res.status}`);
    return data.rows;
  };
}
