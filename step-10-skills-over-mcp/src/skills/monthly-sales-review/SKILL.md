---
name: monthly-sales-review
description: Prepare a monthly sales review for the signed-in company using its company-scoped sales tools. Use when the user asks for a monthly sales review, a sales recap, or help understanding a month's sales performance, top products or top customers.
---

# Monthly sales review

Use this playbook to prepare a clear, grounded monthly sales review for the signed-in company. The server already knows which company the caller belongs to.

## Steps

1. **Confirm the period.** Identify the month the user wants reviewed. If the month or date range is unclear (for example, "the last month" without a year), ask the user to confirm before pulling data.
2. **Stay inside the signed-in company.** Use only the company-scoped sales tools. Never ask for a company ID, never pass one in tool arguments, and never write or ask for ad-hoc SQL. The server enforces company isolation on every call.
3. **Pull the headline and trend totals.** Call `get_sales_summary` with `group: "month"` for the monthly trend. Use the requested month's bucket as the headline total. Do not add up order totals yourself; report the totals the tool returns.
4. **Pull the breakdowns.** Call `get_sales_summary` with `group: "product"` and `group: "customer"` to identify top products and customers. Be clear that these breakdowns cover the company's sales overall unless the user asks for a company-wide ranking; the summary tool has no date-range filter.
5. **Pull supporting order detail.** Call `list_orders` with `dateFrom` and `dateTo` set to the first and last day of the requested month (ISO dates, inclusive). Page through with `nextCursor` only if more orders are needed. Use this detail to illustrate notable orders, not to recalculate totals.
6. **Choose the right widgets.** When the host supports MCP Apps, the sales tools render their widgets for the user: `get_sales_summary` uses the SalesChart widget and `list_orders` uses the OrdersTable widget. Do not call tools just to force a widget; call them for the data the review needs. In clients without widgets, rely on the tools' text and structured results.
7. **Do not create orders during a review.** Use `create_order` (and its OrderForm widget) only when the user explicitly asks to create or place a new order. It is admin-only and is not part of a monthly review.
8. **Write the summary.** Give a short narrative grounded in the tool results:
   - Headline sales total for the month, using the exact number from `get_sales_summary`.
   - Notable changes, such as the month-over-month direction, only when the monthly data supports them.
   - Top products and top customers, labelled as overall rankings when they are not limited to the month.
   - A few practical recommendations that follow from those numbers, such as following up with a top customer or reviewing a slow product.
9. **Handle empty or missing data honestly.** If a tool reports no sales for the period, say so plainly and suggest next steps such as checking the date range or creating an order. Never invent numbers, customers, products or comparisons.

Keep the final review concise: lead with the headline, then the most important drivers, then recommendations. Cite the exact figures from tool output.
