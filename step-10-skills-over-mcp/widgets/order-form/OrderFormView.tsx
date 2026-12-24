import type { OrderFormActions, OrderFormState } from "./data";
import { formatMoney, MAX_ORDER_ITEMS } from "./data";

// Presentational view for every OrderForm state. All values, messages and tool
// results are rendered as React text children, never as HTML.
export function OrderFormView({
  state,
  actions = {},
}: {
  state: OrderFormState;
  actions?: OrderFormActions;
}) {
  if (state.phase === "loading") {
    return (
      <section className="widget-shell order-widget" aria-busy="true">
        <header className="order-header">
          <h1>New order</h1>
        </header>
        <div className="order-state" role="status">
          <p>Loading order form…</p>
        </div>
      </section>
    );
  }

  if (state.phase === "success" && state.order) {
    const order = state.order;
    return (
      <section className="widget-shell order-widget">
        <header className="order-header">
          <h1>New order</h1>
        </header>
        <div className="order-result" role="status" aria-live="polite">
          <h2>Order created</h2>
          <p className="order-result-summary">
            {state.message ??
              `Order ${order.orderId} created for customer ${order.customerId}. Total: ${formatMoney(order.total)}.`}
          </p>

          <dl className="order-details">
            <div className="order-detail">
              <dt>Order ID</dt>
              <dd className="order-mono">{order.orderId}</dd>
            </div>
            <div className="order-detail">
              <dt>Customer ID</dt>
              <dd>{order.customerId}</dd>
            </div>
            <div className="order-detail">
              <dt>Total</dt>
              <dd>{formatMoney(order.total)}</dd>
            </div>
          </dl>

          {order.items.length > 0 ? (
            <div className="order-summary-scroll">
              <table className="order-summary-table">
                <caption className="order-visually-hidden">Items in this order</caption>
                <thead>
                  <tr>
                    <th scope="col">Product ID</th>
                    <th scope="col" className="order-number">
                      Quantity
                    </th>
                    <th scope="col" className="order-number">
                      Unit price
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {order.items.map((item, index) => (
                    <tr key={`${index}-${item.productId}`}>
                      <td>{item.productId}</td>
                      <td className="order-number">{item.quantity}</td>
                      <td className="order-number">{formatMoney(item.unitPrice)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          <div className="order-actions">
            <button
              type="button"
              className="order-button order-button-primary"
              onClick={() => actions.onReset?.()}
            >
              Create another order
            </button>
          </div>
        </div>
      </section>
    );
  }

  const submitting = state.phase === "submitting";
  const canAddItem = state.draft.items.length < MAX_ORDER_ITEMS && !submitting;

  return (
    <section className="widget-shell order-widget">
      <header className="order-header">
        <h1>New order</h1>
      </header>
      <p className="order-intro">
        Enter a customer and product IDs that belong to your company. Only your
        company&apos;s customers and products can be ordered.
      </p>

      {state.phase === "error" && state.message ? (
        <div className="order-error" role="alert">
          <p className="widget-error">{state.message}</p>
        </div>
      ) : null}

      <form
        className="order-form"
        aria-busy={submitting}
        onSubmit={(event) => actions.onSubmit?.(event)}
      >
        <div className="order-field">
          <label htmlFor="order-customer-id">Customer ID</label>
          <input
            id="order-customer-id"
            name="customerId"
            type="text"
            value={state.draft.customerId}
            placeholder="e.g. cust-001"
            maxLength={50}
            autoComplete="off"
            disabled={submitting}
            onChange={(event) => actions.onCustomerIdChange?.(event.target.value)}
          />
        </div>

        <div className="order-field">
          <label htmlFor="order-date">
            Order date <span className="order-optional">(optional)</span>
          </label>
          <input
            id="order-date"
            name="orderDate"
            type="date"
            value={state.draft.orderDate}
            disabled={submitting}
            onChange={(event) => actions.onOrderDateChange?.(event.target.value)}
          />
        </div>

        <fieldset className="order-items" disabled={submitting}>
          <legend>Items</legend>
          <div className="order-items-header" aria-hidden="true">
            <span>Product ID</span>
            <span>Quantity</span>
            <span />
          </div>

          {state.draft.items.map((item, index) => (
            <div className="order-item-row" key={index}>
              <div className="order-item-field">
                <label htmlFor={`order-item-${index}-product`} className="order-label">
                  Product ID {index + 1}
                </label>
                <input
                  id={`order-item-${index}-product`}
                  name={`productIds[${index}]`}
                  type="text"
                  value={item.productId}
                  placeholder="e.g. prod-001"
                  maxLength={50}
                  autoComplete="off"
                  disabled={submitting}
                  onChange={(event) =>
                    actions.onItemProductChange?.(index, event.target.value)
                  }
                />
              </div>

              <div className="order-item-field order-item-qty">
                <label htmlFor={`order-item-${index}-quantity`} className="order-label">
                  Quantity
                </label>
                <input
                  id={`order-item-${index}-quantity`}
                  name={`quantities[${index}]`}
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={item.quantity}
                  disabled={submitting}
                  onChange={(event) =>
                    actions.onItemQuantityChange?.(index, event.target.value)
                  }
                />
              </div>

              {state.draft.items.length > 1 ? (
                <button
                  type="button"
                  className="order-button order-button-secondary order-remove"
                  aria-label={`Remove item ${index + 1}`}
                  disabled={submitting}
                  onClick={() => actions.onRemoveItem?.(index)}
                >
                  Remove
                </button>
              ) : (
                <span className="order-remove-spacer" />
              )}
            </div>
          ))}

          <div className="order-items-actions">
            <button
              type="button"
              className="order-button order-button-secondary"
              disabled={!canAddItem}
              onClick={() => actions.onAddItem?.()}
            >
              Add item
            </button>
            <span className="order-items-limit">
              {state.draft.items.length} of {MAX_ORDER_ITEMS}
            </span>
          </div>
        </fieldset>

        <div className="order-actions">
          <button
            type="submit"
            className="order-button order-button-primary"
            disabled={submitting}
          >
            {submitting ? "Creating order…" : "Create order"}
          </button>
          <span className="order-status" role="status" aria-live="polite">
            {submitting ? "Submitting order…" : ""}
          </span>
        </div>
      </form>
    </section>
  );
}
