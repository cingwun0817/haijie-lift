/**
 * 導向站內的路徑。用相對的 Location，不用 request.url 組網址：
 * 在 docker 或反向代理後面，request.url 的主機是容器內部的位址（例如 0.0.0.0:3000），瀏覽器連不到。
 */
export function redirectWithinSite(path: string): Response {
  return new Response(null, { status: 307, headers: { Location: path } });
}
