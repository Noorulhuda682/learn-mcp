import type { OrdersData, OrdersViewState } from "./data";

function formatTotal(total: string): string {
  // Totals are decimal strings from the database. Prefix the currency without
  // converting through a float.
  return /^-?\d+(?:\.\d+)?$/.test(total) ? `$${total}` : total;
}

function OrdersTable({ data }: { data: OrdersData }) {
  return (
    <section className="widget-shell orders-widget" aria-label="Orders">
      <header className="orders-header">
        <h1>Orders</h1>
        <p className="orders-summary">
          {data.orders.length === 1 ? "1 order" : `${data.orders.length} orders`}
          {data.hasMore ? " · more available" : ""}
        </p>
      </header>

      {data.orders.length === 0 ? (
        <div className="orders-state" role="status">
          <p>No orders to show yet.</p>
          <p className="orders-hint">
            Ask the assistant to create an order or adjust the filters.
          </p>
        </div>
      ) : (
        <>
          <div className="orders-scroll">
            <table className="orders-table">
              <caption className="orders-caption">Orders for your company</caption>
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Products</th>
                  <th scope="col" className="orders-total">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((order) => (
                  <tr key={order.orderId}>
                    <td>
                      <span className="orders-date">{order.orderDate}</span>
                      <span className="orders-sub orders-mono">{order.orderId}</span>
                    </td>
                    <td>
                      <span className="orders-customer">{order.customerName}</span>
                      <span className="orders-sub">
                        {order.customerCity} · {order.customerId}
                      </span>
                    </td>
                    <td className="orders-products">
                      {order.productNames.length > 0
                        ? order.productNames.join(", ")
                        : "No items"}
                    </td>
                    <td className="orders-total">{formatTotal(order.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.hasMore ? (
            <p className="orders-more">
              More orders are available. Ask the assistant to show the next page.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

// Presentational view for every OrdersTable state. Untrusted order fields are
// rendered only as React children (text nodes), never injected as HTML.
export function OrdersTableView({ state }: { state: OrdersViewState }) {
  if (state.status === "loading") {
    return (
      <section className="widget-shell orders-widget" aria-busy="true">
        <header className="orders-header">
          <h1>Orders</h1>
        </header>
        <div className="orders-state" role="status">
          <p>Loading orders…</p>
        </div>
      </section>
    );
  }

  if (state.status === "error") {
    return (
      <section className="widget-shell orders-widget">
        <header className="orders-header">
          <h1>Orders</h1>
        </header>
        <div className="orders-state" role="alert">
          <p className="widget-error">{state.message}</p>
        </div>
      </section>
    );
  }

  return <OrdersTable data={state.data} />;
}
