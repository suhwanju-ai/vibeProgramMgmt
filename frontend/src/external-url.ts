const webProtocols = ["http:", "https:"];
export const linkProtocols = [...webProtocols, "mailto:"];

/**
 * 회원이 넣은 주소를 읽는다. 다른 화면으로 나가는 완전한 주소가 아니면 `undefined`다.
 * 링크에는 입력한 글자가 아니라 결과의 `href`를 쓴다. `https:/admin`처럼 이 사이트의 경로로 읽힐 수 있는 글자가 있다.
 */
export function externalUrl(value: string | null, protocols = webProtocols): URL | undefined {
  if (value === null || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return protocols.includes(url.protocol) ? url : undefined;
}
