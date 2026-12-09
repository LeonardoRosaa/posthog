// Scratch story for the ticket 08 browser check. Not for commit.
import { Meta, StoryObj } from '@storybook/react'
import { HttpResponse } from 'msw'
import posthog from 'posthog-js'

import { recordingMetaJson } from 'scenes/session-recordings/__mocks__/recording_meta'
import { snapshotsAsJSONLines } from 'scenes/session-recordings/__mocks__/recording_snapshots'
import { SessionPlayerModal } from 'scenes/session-recordings/player/modal/SessionPlayerModal'
import { sessionPlayerModalLogic } from 'scenes/session-recordings/player/modal/sessionPlayerModalLogic'
import { playerSettingsLogic } from 'scenes/session-recordings/player/playerSettingsLogic'

import { useStorybookMocks } from '~/mocks/browser'
import { InsightActorsQuery, NodeKind } from '~/queries/schema/schema-general'

import { PersonsModal as PersonsModalComponent } from './PersonsModal'

const w = window as any
w.__captures = w.__captures ?? []
if (!w.__captureWrapped) {
    const original = posthog.capture.bind(posthog)
    ;(posthog as any).capture = (name: string, props?: Record<string, any>, options?: any) => {
        w.__captures.push({ name, props })
        return original(name, props, options)
    }
    w.__captureWrapped = true
}
w.__playerSettingsLogic = playerSettingsLogic
w.__sessionPlayerModalLogic = sessionPlayerModalLogic

const meta: Meta = {
    title: 'Scratch/Persons Modal Recording Navigation',
    parameters: { layout: 'fullscreen', viewMode: 'story', mockDate: '2023-05-02' },
}
export default meta

type Story = StoryObj<{}>

const QUERY: InsightActorsQuery = {
    kind: NodeKind.InsightActorsQuery,
    source: {
        kind: NodeKind.TrendsQuery,
        series: [{ kind: NodeKind.EventsNode, event: '$pageview', name: '$pageview' }],
        interval: 'day',
        dateRange: { date_from: '2023-04-25', date_to: '2023-05-02' },
    },
    day: '2023-05-01',
    series: 0,
    includeRecordings: true,
}

const recording = (sessionId: string, timestamp: string): Record<string, any> => ({
    session_id: sessionId,
    events: [{ uuid: `event-${sessionId}`, timestamp, window_id: 'window-1' }],
})

const PEOPLE: [string, string, Record<string, any>[]][] = [
    [
        'person-ada',
        'ada@example.com',
        [recording('rec-ada-later', '2023-05-01T14:46:30Z'), recording('rec-ada-earlier', '2023-05-01T14:46:22Z')],
    ],
    ['person-ben', 'ben@example.com', []],
    ['person-cy', 'cy@example.com', [recording('rec-cy', '2023-05-01T14:46:25Z')]],
    ['person-dee', 'dee@example.com', [recording('rec-dee', '2023-05-01T14:46:25Z')]],
]

const actorsResponse = (hasMore: boolean): Record<string, any> => ({
    columns: ['actor', 'event_count', 'matched_recordings'],
    results: PEOPLE.map(([id, email, recordings]) => [
        {
            id,
            distinct_ids: [email],
            is_identified: true,
            properties: { email },
            created_at: '2023-04-01T00:00:00Z',
        },
        recordings.length + 1,
        recordings,
    ]),
    hasMore,
    limit: 100,
    offset: 0,
    missing_actors_count: 0,
})

function useMocks(hasMore: boolean): void {
    useStorybookMocks({
        get: {
            '/api/environments/:team_id/session_recordings/:id/': ({ params }) => [
                200,
                { ...recordingMetaJson, id: params.id },
            ],
            '/api/environments/:team_id/session_recordings/:id/snapshots': ({ request }) => {
                if (new URL(request.url).searchParams.get('source') === 'blob_v2') {
                    return new HttpResponse(snapshotsAsJSONLines())
                }
                return [
                    200,
                    {
                        sources: [
                            {
                                source: 'blob_v2',
                                start_timestamp: '2023-05-01T14:46:20.877000Z',
                                end_timestamp: '2023-05-01T14:46:32.745000Z',
                                blob_key: '0',
                            },
                        ],
                    },
                ]
            },
        },
        post: {
            '/api/environments/:team_id/query/:kind/': ({ params }) => [
                200,
                params.kind === NodeKind.ActorsQuery ? actorsResponse(hasMore) : {},
            ],
        },
    })
}

function Scene({ hasMore }: { hasMore: boolean }): JSX.Element {
    useMocks(hasMore)
    return (
        <div className="p-4">
            <PersonsModalComponent
                title="Results on 1 May"
                query={QUERY}
                additionalSelect={{ value_at_data_point: 'event_count', matched_recordings: 'matched_recordings' }}
                inline
            />
            <SessionPlayerModal />
        </div>
    )
}

export const EveryoneLoaded: Story = { render: () => <Scene hasMore={false} /> }
export const MorePeopleToLoad: Story = { render: () => <Scene hasMore={true} /> }
