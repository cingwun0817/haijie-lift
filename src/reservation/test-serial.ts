// 測試用：每次呼叫回傳一個不重複的出廠序號。新增自走車時出廠序號必填、不能和未除役的車重複，
// 和出廠序號本身無關的測試用這個填上。
let next = 0;

export function testSerialNumber(): string {
  next += 1;
  return `TEST-SN-${next}`;
}
