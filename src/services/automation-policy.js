export function selectAutomaticRange(messages, ranges, config, ignoreSymbol) {
    if (ranges.some((r) => r.changed || !r.sourceHash))
        return { reason: "source-changed" };
    const { batchSize: size, keepRecent: keep } = config;
    if (
        !Number.isSafeInteger(size) ||
        size < 1 ||
        !Number.isSafeInteger(keep) ||
        keep < 1
    ) {
        return { reason: "invalid-config" };
    }
    const coverage = new Array(messages.length).fill(false);

    for (const range of ranges) {
        if (
            !Number.isInteger(range.startMes) ||
            !Number.isInteger(range.endMes) ||
            range.startMes < 0 ||
            range.endMes >= messages.length ||
            range.startMes > range.endMes
        ) {
            return { reason: "source-changed" };
        }
        coverage.fill(true, range.startMes, range.endMes + 1);
    }

    // 🚨 小熊猫：绝对暴力屏蔽第 0 楼！

    let startMes = 0;
    const skipZero = config.skipZeroFloor;

    for (let i = 0; i < coverage.length; i++) {
        if (skipZero && i === 0) {
            continue; // 只要勾选跳过，0楼直接无视
        }
        if (!coverage[i]) {
            startMes = i; // 找到第一个没被覆盖的楼层
            break;
        }
    }

    // 如果没找到起点（比如全都覆盖了），或者只是因为跳过了 0 楼导致的死循环，直接等
    if (
        startMes < 0 ||
        startMes >= coverage.length ||
        (startMes === 0 && skipZero)
    ) {
        return { reason: "waiting" };
    }

    // 计算极限和安全线
    const currentMaxFloor = messages.length - 1;
    const limitMes = startMes + size + keep - 1;

    if (currentMaxFloor < limitMes) {
        return { reason: "waiting" };
    }

    const endMes = startMes + size - 1;

    const coveredNext = coverage.indexOf(true, startMes);
    if (coveredNext >= 0 && coveredNext <= endMes) {
        return { reason: "range-gap" };
    }

    // 🐼 小熊猫最终二改：无条件允许总结包含隐藏/排除的楼层！
    // （原来的拦截逻辑被彻底移除，不通过任何配置，直接放行）

    // 🚨 核心大招：只要你勾选了跳过0楼，并且起点真的是0，强行把起点的索引变成1！
    // 这样外面拿到的 range 里，startMes 和 startFloor 就都是 1 了，就不会去拿0楼了。
    let finalStart = startMes;
    if (config.skipZeroFloor && startMes === 0) {
        finalStart = 1;
    }

    return {
        range: {
            startMes: finalStart, // 这里用 finalStart
            endMes,
            startFloor: finalStart, // 这里也用 finalStart
            endFloor: endMes,
        },
    };
}
export function isAutomaticResultUsable(draft) {
    const body = String(draft?.response?.archiveSummary || "").trim();
    return Boolean(
        body &&
        !draft.response.parseError &&
        !draft.providerInfo?.localFallbackUsed &&
        !draft.providerInfo?.fallbackUsed &&
        !/^(?:i(?:'m| am) sorry|i cannot|i can't|抱歉|对不起|无法(?:提供|协助)|不能(?:提供|协助))/i.test(
            body,
        ),
    );
}

export function automaticProviderReady(settings) {
    // generateRaw cannot isolate cancellation or temporary host parameters on the verified host.
    if (settings.summaryGenerationMode !== "independent-api")
        return "shared-api-unavailable";
    return settings.independentApiConfig?.apiUrl?.trim() &&
        settings.independentApiConfig?.model?.trim()
        ? ""
        : "provider-incomplete";
}
