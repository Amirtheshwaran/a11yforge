import { useEffect, useRef, useState } from "react";
import "./styles.css";

export default function App() {
  const [quantity, setQuantity] = useState(1);
  const [modalOpen, setModalOpen] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  // Move keyboard focus into the dialog when it opens.
  useEffect(() => {
    if (modalOpen) {
      closeButtonRef.current?.focus();
    }
  }, [modalOpen]);

  return (
    <div className="page">
      <header className="site-header">
        <span className="store-name">Broken Shop</span>
      </header>
      <main className="content">
        <h1>Everyday Ceramic Mug</h1>

        <img className="product-image" src="/product.svg" />

        <p className="price">$18.00</p>

        <section aria-labelledby="quantity-heading">
          <h2 id="quantity-heading">Quantity</h2>
          <div className="quantity-row">
            <button
              type="button"
              className="quantity-decrement"
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="2" y="7" width="12" height="2" fill="currentColor" />
              </svg>
            </button>
            <span className="quantity-value">{quantity}</span>
            <button
              type="button"
              className="quantity-increment"
              aria-label="Increase quantity"
              onClick={() => setQuantity((q) => q + 1)}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="2" y="7" width="12" height="2" fill="currentColor" />
                <rect x="7" y="2" width="2" height="12" fill="currentColor" />
              </svg>
            </button>
          </div>
        </section>

        <section aria-labelledby="checkout-heading">
          <h2 id="checkout-heading">Checkout</h2>
          <div className="field">
            <label htmlFor="full-name">Full name</label>
            <input
              id="full-name"
              name="full-name"
              type="text"
              autoComplete="name"
              placeholder="Ada Lovelace"
            />
          </div>
          <div className="field">
            <div className="field-label-text">Email</div>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
            />
          </div>
          <p className="fine-print">
            Shipping is calculated at checkout and may take up to 10 days.
          </p>
          <button type="button" className="place-order">
            Place order
          </button>
          <button
            type="button"
            className="proceed-to-checkout"
            onClick={() => setModalOpen(true)}
          >
            Proceed to checkout
          </button>
          {modalOpen && (
            <div className="modal-overlay">
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="checkout-modal-title"
                data-testid="checkout-modal"
                id="checkout-modal"
                className="checkout-modal"
              >
                <h2 id="checkout-modal-title">Checkout</h2>
                <button
                  type="button"
                  ref={closeButtonRef}
                  id="checkout-modal-close"
                  className="checkout-modal-close"
                  onClick={() => setModalOpen(false)}
                >
                  Close
                </button>
                <div className="field">
                  <label htmlFor="checkout-modal-email">
                    Email for receipt
                  </label>
                  <input
                    id="checkout-modal-email"
                    name="checkout-modal-email"
                    type="email"
                    autoComplete="email"
                  />
                </div>
                <button
                  type="button"
                  id="checkout-modal-continue"
                  className="checkout-modal-continue"
                  onClick={() => setModalOpen(false)}
                >
                  Continue
                </button>
              </div>
            </div>
          )}
        </section>
      </main>
      <footer className="site-footer">
        <a id="background-control" href="#shipping-info">
          Shipping info
        </a>{" "}
        <a id="background-help" href="#help">
          Help
        </a>
      </footer>
    </div>
  );
}
