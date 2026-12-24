/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 philosolog
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { definePluginSettings } from "@api/Settings";
import { getUserSettingLazy } from "@api/UserSettings";
import { DownArrow } from "@components/Icons";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Message } from "@vencord/discord-types";
import { MessageType } from "@vencord/discord-types/enums";
import { findComponentByCodeLazy } from "@webpack";
import {
    ChannelStore,
    MessageActions,
    MessageStore,
    Popout,
    React,
    RelationshipStore,
    useRef,
    UserStore,
    useState,
    useStateFromStores,
} from "@webpack/common";

const ChannelMessage = findComponentByCodeLazy(
    "childrenExecutedCommand:",
    ".hideAccessories",
);
const UserProfile = findComponentByCodeLazy(
    ".isNonUserBot()?",
    ",onClickContainer:",
);
const MessageDisplayCompact = getUserSettingLazy(
    "textAndImages",
    "messageDisplayCompact",
)!;

interface ReplyWindowContextValue {
    depth: number;
    ancestorIds: readonly string[];
}

let ReplyWindowContext: React.Context<ReplyWindowContextValue | null>;

function getReplyWindowContext() {
    return (ReplyWindowContext ??=
        React.createContext<ReplyWindowContextValue | null>(null));
}

const settings = definePluginSettings({
    maxDepth: {
        description: "Maximum reply nesting depth",
        type: OptionType.SLIDER,
        markers: [0, 1, 2, 3, 4, 5, 6, 7, 8],
        default: 0,
        stickToMarkers: true,
        componentProps: {
            onValueRender: (value: number) =>
                value === 0 ? "∞" : String(value),
            onMarkerRender: (value: number) =>
                value === 0 ? "∞" : String(value),
        },
    },
});

function getCachedMessages(channelId: string): Message[] {
    const messages = MessageStore.getMessages(channelId);
    const candidates = [
        ...(messages._before?._messages ?? []),
        ...(messages._array ?? []),
        ...(messages._after?._messages ?? []),
        ...Object.values(messages._before?._map ?? {}),
        ...Object.values(messages._map ?? {}),
        ...Object.values(messages._after?._map ?? {}),
    ];
    const uniqueMessages = new Map<string, Message>();

    for (const candidate of candidates) {
        const canonicalMessage =
            MessageStore.getMessage(channelId, candidate.id) ?? candidate;
        uniqueMessages.set(candidate.id, canonicalMessage);
    }

    return Array.from(uniqueMessages.values()).sort((a, b) => {
        if (a.id === b.id) return 0;
        return BigInt(a.id) < BigInt(b.id) ? -1 : 1;
    });
}

function getDirectReplies(message: Message, ancestorIds: readonly string[]) {
    const repliesByParent = new Map<string, Message[]>();

    for (const reply of getCachedMessages(message.channel_id)) {
        // Pin notices and forwards also reference a message.
        if (reply.type !== MessageType.REPLY) continue;
        const parentId = reply.messageReference?.message_id;
        if (!parentId) continue;

        const replies = repliesByParent.get(parentId);
        if (replies) replies.push(reply);
        else repliesByParent.set(parentId, [reply]);
    }

    const collect = (parentId: string, seen: Set<string>): Message[] =>
        (repliesByParent.get(parentId) ?? []).flatMap(reply => {
            if (seen.has(reply.id)) return [];
            const nextSeen = new Set(seen).add(reply.id);

            if (RelationshipStore.isBlockedOrIgnored(reply.author.id))
                return collect(reply.id, nextSeen);

            return [reply];
        });

    return collect(message.id, new Set(ancestorIds));
}

function ReplyMessageWindow({
    message,
    depth,
    ancestorIds,
    compact,
}: {
    message: Message;
    depth: number;
    ancestorIds: readonly string[];
    compact: boolean;
}) {
    const channel = ChannelStore.getChannel(message.channel_id);
    const ReplyWindow = getReplyWindowContext();
    const profileTargetRef = useRef<HTMLElement>(null);
    const [showProfile, setShowProfile] = useState(false);
    const context = React.useMemo<ReplyWindowContextValue>(
        () => ({
            depth,
            ancestorIds: [...ancestorIds, message.id],
        }),
        [ancestorIds, depth, message.id],
    );
    if (!channel) return null;

    return (
        <ReplyWindow.Provider value={context}>
            <Popout
                position="right"
                align="center"
                shouldShow={showProfile}
                targetElementRef={profileTargetRef}
                onRequestClose={() => setShowProfile(false)}
                renderPopout={popoutProps => (
                    <UserProfile
                        {...popoutProps}
                        user={message.author}
                        currentUser={UserStore.getCurrentUser()}
                        guildId={channel.getGuildId()}
                        channelId={channel.id}
                    />
                )}
            >
                {() => (
                    <div
                        className="vc-show-replies-window"
                        onClickCapture={event => {
                            const { target } = event;
                            if (!(target instanceof Element)) return;
                            if (
                                target.closest(".vc-show-replies-window") !==
                                event.currentTarget
                            )
                                return;

                            const usernameTarget = target.closest<HTMLElement>(
                                `[id="message-username-${message.id}"] [role="button"]`,
                            );
                            const avatarTarget = Array.from(
                                event.currentTarget.querySelectorAll<HTMLElement>(
                                    "[class*='avatar']",
                                ),
                            ).find(candidate => {
                                if (
                                    candidate.closest(".vc-show-replies-window") !==
                                        event.currentTarget ||
                                    candidate.closest("[class*='repliedMessage']")
                                )
                                    return false;

                                const bounds = candidate.getBoundingClientRect();
                                return (
                                    event.clientX >= bounds.left &&
                                    event.clientX <= bounds.right &&
                                    event.clientY >= bounds.top &&
                                    event.clientY <= bounds.bottom
                                );
                            });
                            const authorTarget = usernameTarget ?? avatarTarget;
                            if (
                                !authorTarget ||
                                authorTarget.closest("[class*='repliedMessage']")
                            )
                                return;

                            event.preventDefault();
                            event.stopPropagation();
                            profileTargetRef.current = authorTarget;
                            setShowProfile(value => !value);
                        }}
                    >
                        <button
                            type="button"
                            className="vc-show-replies-jump"
                            aria-label="Jump to message"
                            onClick={event => {
                                event.stopPropagation();
                                MessageActions.jumpToMessage({
                                    channelId: message.channel_id,
                                    messageId: message.id,
                                    flash: true,
                                });
                            }}
                        >
                            <DownArrow />
                        </button>
                        <ChannelMessage
                            id={`show-replies-${message.channel_id}-${message.id}`}
                            message={message}
                            channel={channel}
                            compact={compact}
                            subscribeToComponentDispatch={false}
                        />
                    </div>
                )}
            </Popout>
        </ReplyWindow.Provider>
    );
}

function ShowRepliesAccessory({ message }: { message: Message }) {
    const [open, setOpen] = useState(false);
    const compact = MessageDisplayCompact.useSetting();
    const { maxDepth } = settings.use(["maxDepth"]);
    const replyWindow = React.useContext(getReplyWindowContext());
    const depth = replyWindow?.depth ?? 0;
    const ancestorIds = React.useMemo(
        () => replyWindow?.ancestorIds ?? [message.id],
        [message.id, replyWindow],
    );
    const replies = useStateFromStores(
        [MessageStore, RelationshipStore],
        () =>
            maxDepth && depth >= maxDepth
                ? []
                : getDirectReplies(message, ancestorIds),
        [message, maxDepth, depth, ancestorIds],
    );
    const replyCount = replies.length;

    if (!replyCount) return null;

    return (
        <div className="vc-show-replies">
            <button
                type="button"
                className="vc-show-replies-toggle"
                onClick={e => {
                    e.stopPropagation();
                    setOpen(value => !value);
                }}
                aria-label={`${open ? "Hide" : "View"} ${replyCount} ${replyCount === 1 ? "reply" : "replies"}`}
                aria-expanded={open}
            >
                <span>
                    {replyCount} {replyCount === 1 ? "reply" : "replies"}
                </span>
            </button>
            {open && (
                <div className="vc-show-replies-thread">
                    {replies.map(reply => (
                        <ReplyMessageWindow
                            key={reply.id}
                            message={reply}
                            depth={depth + 1}
                            ancestorIds={ancestorIds}
                            compact={compact}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}

export default definePlugin({
    name: "ShowReplies",
    description: "Adds a button to expose a message's replies",
    authors: [Devs.philosolog],
    tags: ["Chat", "Appearance"],
    settings,
    restartNeeded: true,
    renderMessageAccessory({ message }) {
        if (message.type !== 0 && message.type !== 19) return null;

        return <ShowRepliesAccessory message={message} />;
    },
});
