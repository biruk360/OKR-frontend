import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { canEditKeyResultWithObjectiveContext, canViewSprint, type UserRole } from '@/lib/permissions'
import { inviteToSprint } from '@/lib/sprints/participants'
import { resolveParams, type RouteIdParams } from '@/lib/resolve-route-params'
import { recordActivity } from '@/lib/activity-log'
import { isDueReminder, shouldResetReminderSentAt } from '@/lib/todos/due-reminders'
import { anchorDayOnSave, isRecurrenceRule } from '@/lib/todos/recurrence'
import { emit, resolveTodoStakeholders } from '@/lib/notifications'
import { broadcastSprintEvent } from '@/lib/pusher'
import { recalcKrFromInitiatives, recalcNodeAndAncestors } from '@/lib/objectiveProgress'
import { canReadTodo, canWriteTodo } from '@/lib/todos/access'
import { TODO_INCLUDE, updateCard } from '@/lib/todos/update-card'
import { snapshotTodoAttachmentFiles, purgeDeletedTodoAttachments } from '@/lib/attachments/todo-delete'
import {
  apiSuccess,
  apiBadRequest,
  apiError,
  apiForbidden,
  apiNotFound,
  withAuth,
} from '@/lib/api'

/**
 * GET /api/todos/[id] — single initiative/todo with relations matching the list endpoint shape.
 * Powers the global initiative detail modal opened from anywhere in the app.
 */

export const GET = withAuth<RouteIdParams>(async (_request, { session, params }) => {
  const { id: todoId } = await resolveParams(params)
  if (!todoId) return apiBadRequest('Invalid todo id')
  // Card read rule (lib/todos/access.ts). A card the caller may not read answers
  // exactly like a missing one, so ids cannot be probed.
  if (!(await canReadTodo(session.user, todoId))) return apiNotFound('To-do not found')
  const todo = await prisma.todo.findUnique({ where: { id: todoId }, include: TODO_INCLUDE })
  if (!todo) return apiNotFound('To-do not found')
  const shaped = {
    ...todo,
    keyResult: todo.keyResult ? {
      id: todo.keyResult.id,
      title: todo.keyResult.title,
      objective: {
        id: todo.keyResult.objective.id,
        title: todo.keyResult.objective.title,
        level: todo.keyResult.objective.level,
        timeframeName: todo.keyResult.objective.timeframe?.name ?? '',
      },
    } : null,
    objective: todo.objective ? {
      id: todo.objective.id,
      title: todo.objective.title,
      level: todo.objective.level,
      timeframeName: todo.objective.timeframe?.name ?? '',
    } : null,
  }
  return apiSuccess(shaped)
})

export const PATCH = withAuth<RouteIdParams>(updateCard)

export const DELETE = withAuth<RouteIdParams>(async (_request, { session, params }) => {
  const { id: todoId } = await resolveParams(params)
  if (!todoId) return apiBadRequest('Invalid todo id')

  const existingTodo = await prisma.todo.findUnique({
    where: { id: todoId },
    include: {
      keyResult: {
        include: {
          objective: {
            include: {
              owner: { select: { id: true, name: true } },
            },
          },
        },
      },
    },
  })

  if (!existingTodo) return apiNotFound('To-do not found')

  const kr = existingTodo.keyResult
  let canManageKr = false
  if (kr) {
    canManageKr = await canEditKeyResultWithObjectiveContext(
      session.user.role as UserRole,
      session.user.id,
      { ownerId: kr.ownerId, objectiveId: kr.objectiveId },
      {
        level: kr.objective.level,
        ownerId: kr.objective.ownerId,
        departmentId: kr.objective.departmentId,
      }
    )
  }
  const hasAccess =
    session.user.id === existingTodo.creatorId ||
    canManageKr ||
    session.user.role === 'ADMIN'

  if (!hasAccess) {
    return apiForbidden('Insufficient permissions to delete this to-do')
  }

  // The cascade drops the card's TodoAttachment rows — the only record of where
  // its files are — so note them first; bytes go only once the delete succeeded.
  const attachmentSnapshot = await snapshotTodoAttachmentFiles(todoId)
  await prisma.todo.delete({ where: { id: todoId } })
  try {
    await purgeDeletedTodoAttachments(todoId, attachmentSnapshot)
  } catch (err) {
    // The card is gone either way; leftover bytes are not worth failing the delete.
    console.error('[todos/delete] attachment cleanup failed', { todoId, err })
  }

  if (existingTodo.keyResult) {
    await recordActivity({
      entityType: 'KEY_RESULT',
      keyResultId: existingTodo.keyResultId,
      objectiveId: existingTodo.keyResult.objectiveId,
      action: 'INITIATIVE_REMOVED',
      actorId: session.user.id,
      metadata: { initiativeId: todoId, title: existingTodo.title },
    })
  }

  return apiSuccess(null, { message: 'Initiative deleted successfully' })
})
