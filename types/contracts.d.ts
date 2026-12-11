export interface AuthUser {
    id: number | string;
    username: string;
    nickname?: string;
    email?: string;
    avatar?: string;
}

export interface WeeklyItem {
    id: number | string;
    category?: string;
    title: string;
    summary?: string;
    date?: string;
    cover?: string | null;
    weeklyData?: Record<string, any> | null;
    content?: string | null;
    tags?: string | string[];
    annotations?: Array<Record<string, any>>;
    created_at?: string | null;
    updated_at?: string | null;
    is_deleted?: boolean;
    _dirty?: boolean;
}

export interface NoteItem {
    id: number | string;
    title: string;
    content: string;
    date?: string;
    source_url?: string;
    tags?: string | string[];
    annotations?: Array<Record<string, any>>;
    updated_at?: string | null;
    is_deleted?: boolean;
    _dirty?: boolean;
}

export interface BookmarkItem {
    id: number | string;
    type?: string;
    category?: string;
    title: string;
    url: string;
    desc?: string;
    description?: string;
    image?: string | null;
    updated_at?: string | null;
    is_deleted?: boolean;
    _dirty?: boolean;
}

export interface FeedItem {
    id: number | string;
    content: string;
    type?: string;
    media_url?: string | null;
    summary?: string | null;
    tags?: string[];
    created_at?: string | null;
    updated_at?: string | null;
    is_deleted?: boolean;
    _dirty?: boolean;
}

export interface PromptItem {
    id: number | string;
    title: string;
    project?: string;
    scene?: string;
    content: string;
    description?: string;
    tags?: string;
    is_pinned?: number;
    updated_at?: string | null;
    is_deleted?: boolean;
    _dirty?: boolean;
}

export interface AppState {
    authToken: string;
    authUser: AuthUser | null;
    cookieSession: boolean;
    weeklies: WeeklyItem[];
    database: WeeklyItem[];
    notesDatabase: NoteItem[];
    bookmarksDatabase: BookmarkItem[];
    promptsDatabase: PromptItem[];
    feedsDatabase: FeedItem[];
    echoCardsDatabase: Array<Record<string, any>>;
    aiChatHistory: Array<Record<string, any>>;
    isRegisterMode: boolean;
}
