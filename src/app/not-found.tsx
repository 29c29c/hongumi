import Link from "next/link";
export default function NotFound() {
  return (
    <div className="empty">
      <h1>这里还没有故事</h1>
      <p>条目不存在，或没有访问权限。</p>
      <Link href="/">返回首页 →</Link>
    </div>
  );
}
