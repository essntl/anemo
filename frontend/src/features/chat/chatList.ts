/** Whether an address is the chat list (All chats), with any filters: where a chat's back leads. */
export const isChatList = (address: string): boolean => address.split(/[?#]/)[0] === '/chats'
