import { expect, test, vi } from 'vitest'
import { api, type HubState } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

test('removing and adding again puts that favourite first; a rejected add restores its place', async () => {
  const saved = store.data
  const send = vi.spyOn(api, 'favourite').mockResolvedValue({})
  try {
    store.data = { ...saved, favourites: ['2', '3', '1'] }
    await store.toggleFavourite('1')
    expect(store.data.favourites).toEqual(['2', '3'])
    await store.toggleFavourite('1')
    expect(store.data.favourites).toEqual(['1', '2', '3'])
    send.mockRejectedValueOnce(new Error('Rejected'))
    await expect(store.toggleFavourite('4')).rejects.toThrow('Rejected')
    expect(store.data.favourites).toEqual(['1', '2', '3'])
  } finally { send.mockRestore(); store.data = saved }
})

test('a stale order cannot be sent and a delayed reply cannot write into a new viewer', async () => {
  const saved = store.data
  const previous = ['1', '2'], order = ['2', '1']
  const send = vi.spyOn(api, 'reorderFavourites').mockResolvedValue({ favourites: order })
  try {
    store.data = { ...saved, state: {} as HubState, favourites: previous, viewerVersion: 4 }
    await store.reorderFavourites(order, [...previous])
    await store.reorderFavourites(['2', '2'], previous)
    expect(send).not.toHaveBeenCalled()
    const pending = store.reorderFavourites(order, previous)
    store.data = { ...store.data, viewerVersion: 5 }
    await pending
    expect(send).toHaveBeenCalledOnce()
    expect(store.data.favourites).toEqual(previous)
  } finally { send.mockRestore(); store.data = saved }
})
