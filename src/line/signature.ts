import { createHmac, timingSafeEqual } from "node:crypto";

/** LINE webhook 的簽章：以 Channel secret 對原始 body 做 HMAC-SHA256，再以 base64 編碼。 */
export function signBody(body: string, channelSecret: string): string {
  return createHmac("sha256", channelSecret).update(body, "utf8").digest("base64");
}

/** 比對 x-line-signature 標頭；必須用收到的原始 body，不能先解析再序列化。 */
export function verifySignature(body: string, signature: string | null | undefined, channelSecret: string): boolean {
  if (!signature) return false;
  const expected = Buffer.from(signBody(body, channelSecret));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
