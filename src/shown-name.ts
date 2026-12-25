/** The name of a computer or a device as it is shown: "desktop" reads "Desktop". A name that has its capital in the second place stays: iPhone, iMac. */
export const machineLabel = (name: string) => (/^\p{Ll}\p{Lu}/u.test(name) ? name : name.charAt(0).toUpperCase() + name.slice(1))
