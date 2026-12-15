import CustomerDetailClient from "./CustomerDetailClient";

// Static export: one placeholder shell is emitted; the real customer id
// is read from the URL path on the client.
export function generateStaticParams() {
    return [{id: "0"}];
}

export default function Page() {
    return <CustomerDetailClient />;
}
