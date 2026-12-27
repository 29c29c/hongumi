import { AccountError } from "./hongguo-account-rules";
import { describeMetadataCheck } from "./hongguo-metadata-check";
import { SourceReadError } from "./upstream";
export function importFailure(error: unknown, phase: "detail" | "save") {
  let code = "UNKNOWN",
    status: number | undefined,
    message = phase === "detail" ? "来源资料读取失败" : "条目入库失败";
  if (error instanceof AccountError) {
    code = `ACCOUNT_${error.kind}`;
    message = error.message;
  } else if (error instanceof SourceReadError) {
    code = `SOURCE_${error.code}`;
    status = error.status;
    const texts: Record<SourceReadError["code"], string> = {
      HTTP: `元数据服务返回 HTTP ${status || "异常"}，请检查或更新数据服务后重试`,
      NETWORK: "元数据服务连接失败或超时，请检查数据服务",
      RATE: "公开元数据接口限流，已暂停收录，请冷却后手动重试",
      EMPTY: "红果详情为空，未能补齐分集，请稍后重试",
      FORMAT: "来源资料或分集格式不兼容",
      INCOMPLETE: "来源分集不完整或编号重复，未创建条目",
      MISMATCH: "来源返回的作品 ID 不一致，未创建条目",
      UNAVAILABLE: "已下架，无法收录",
    };
    message = error.check ? describeMetadataCheck(error.check) : texts[error.code];
  } else if (error && typeof error === "object") {
    const value = error as { code?: unknown; name?: unknown };
    if (value.name === "ZodError") {
      code = "SOURCE_FORMAT";
      message = "来源资料或分集格式不兼容";
    } else if (
      phase === "save" &&
      typeof value.code === "string" &&
      /^P\d{4}$/.test(value.code)
    ) {
      code = `DB_${value.code}`;
      message = ["P2021", "P2022"].includes(value.code)
        ? "数据库结构与代码不一致，请执行数据库迁移"
        : value.code === "P2028"
          ? "条目入库事务超时，请稍后重试"
          : value.code === "P2002"
            ? "条目或分集记录发生冲突，请刷新后重试"
            : "数据库写入失败，请检查 worker 诊断";
    }
  }
  return {
    message: `${message}（HG_IMPORT_${code}）`,
    diagnostic: {
      phase, code, ...(status ? { httpStatus: status } : {}),
      ...(error instanceof SourceReadError && error.check ? { check: error.check } : {}),
    },
  };
}
