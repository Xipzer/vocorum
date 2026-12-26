import type { ComponentProps } from 'react'

/** A frame of ours, wherever one stands. A frame sent to another address is a step in the history of the whole app: the next
 *  Back changed the frame and nothing he saw, and where the frame was gone by then WebKit showed its address in place of the
 *  app. So one with another address is another frame, whose first page is no step. What a page does by itself inside it is
 *  kept off the history there (web/public/page-frame.js). */
export const Frame = (props: ComponentProps<'iframe'> & { src: string }) => <iframe key={props.src} {...props} />
