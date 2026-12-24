export const PROTOCOL_KEY = "@deepseek-ai/dsh-typert-protocol/remote-methods"
export const protocolStubSource = [
"export class TypertRemoteService { }",
"export function Remote(methodOrOptions, context) { }"
].join("\n")