# Practice shop

A small product page that is broken on purpose. It is the example of a finished check, the tests use it, and it is the one website whose code the AI repair of A11yForge may change. Please do not fix these problems:

| Problem | Where | Check |
| --- | --- | --- |
| The button that lowers the quantity has no name. A screen reader only says "button". | `quantity-decrement` in `src/App.tsx` | `button-name` |
| The product picture has no description. | `product-image` in `src/App.tsx` | `image-alt` |
| The word "Email" next to the field is plain text, so the field has no label. | `email` in `src/App.tsx` | `label` |
| The small print is light grey on white, with a contrast of about 2.85:1 where 4.5:1 is needed. | `fine-print` in `src/styles.css` | `color-contrast` |
| Pressing Tab in the checkout dialog leaves the dialog while it is still open. | `checkout-modal` in `src/App.tsx` | `dialog-focus-escape` |
| Closing the checkout dialog does not take the keyboard back to the button that opened it. | `checkout-modal` in `src/App.tsx` | `dialog-focus-lost` |

There is nothing about this in the code itself, because the model that tries to repair it would read it there.

Start the shop with `pnpm shop` in the main folder of the project, and open http://localhost:3002.
