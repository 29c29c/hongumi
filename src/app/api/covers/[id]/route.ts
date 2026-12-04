import { db } from "@/lib/db";
export async function GET(_req: Request, {params}: {params:Promise<{id:string}>}) {
  const {id} = await params;
  if (!/^[a-f0-9]{64}$/.test(id)) return new Response(null,{status:404});
  const asset = await db.coverAsset.findUnique({where:{id}});
  if (!asset) return new Response(null,{status:404});
  if (!asset.bytes && new URL(_req.url).searchParams.get("local") === "1") return new Response(null,{status:404,headers:{"Cache-Control":"no-store"}});
  if (!asset.bytes) return new Response(null,{status:302,headers:{Location:asset.sourceUrl,"Cache-Control":"no-store"}});
  return new Response(new Uint8Array(asset.bytes),{headers:{"Content-Type":asset.mime,"Cache-Control":"public, max-age=31536000, immutable","X-Content-Type-Options":"nosniff"}});
}
