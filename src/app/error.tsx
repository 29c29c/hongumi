"use client";
export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <div className="empty">
      <h1>页面暂时无法加载</h1>
      <p>请检查数据库连接，或稍后再试。已有记录不会因此删除。</p>
      <button onClick={reset}>重新加载</button>
    </div>
  );
}
