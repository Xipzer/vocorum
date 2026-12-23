// An address cut off in a quote or a name ("https://exam", "https://example.com/chan…") leads nowhere and is
// no link: a host is whole with a dot or a port in it, or a path after it, or is this computer itself.
export const wholeAddress = (url: string) => !url.includes('…') && /^https?:\/\/(?:[^/?#]*[.:]|localhost\b|[^/?#]+[/?#])/i.test(url)
