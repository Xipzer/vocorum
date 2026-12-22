// The words under a setting's label belong to the control beside it: Item gives their id here, and
// the shared controls name it (aria-describedby), so a screen reader reads them with the control.

import { createContext, useContext } from 'react'

export const ItemNote = createContext<string | undefined>(undefined)
export const useItemNote = () => useContext(ItemNote)
