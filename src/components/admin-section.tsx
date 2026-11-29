export default function AdminSection({
  title,
  children,
  open = false,
}: {
  title: string;
  children: React.ReactNode;
  open?: boolean;
}) {
  return (
    <details className="admin-section" open={open}>
      <summary>
        <h2>{title}</h2>
      </summary>
      <div className="admin-section-body">{children}</div>
    </details>
  );
}
