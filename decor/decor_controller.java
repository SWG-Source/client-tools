package script.player;

import script.*;
import script.library.*;

// ======================================================================
//
// decor_controller.java
//
// Server side of Decoration Mode. Attach to players (e.g. alongside
// script.player.player_building) and register the command below in the
// shared command table, which both server and client load:
//   dsrc/sku.0/sys.shared/compiled/game/datatables/command/command_table.tab
// (rebuild the .iff and ship it to the client as well):
//
//   decorSetTransform   scriptHook = decorSetTransform
//
// Usage (sent by the client gizmo on mouse-up, never per frame):
//
//   /decorSetTransform <oid> <cellId> <x> <y> <z> <yaw> <pitch> <roll>
//
//   x, y, z           cell-local position, metres
//   yaw, pitch, roll  degrees, applied from identity as yaw -> pitch -> roll
//                     with the same engine calls /rotateFurniture uses, so the
//                     result matches what the stock commands would produce.
//
// The permission rules mirror player_building.isMoveCommandValid() and
// DoRestoreItemDecorationLayout(); keep them in sync if those change.
//
// Radial menu note: a player script cannot add radial entries to OTHER
// objects (OnObjectMenuRequest only fires on the object's own scripts), so
// "Move with Gizmo" / "Enter Decoration Mode" belong on the client side,
// which sends this command. The server re-checks everything here.
//
// ======================================================================

public class decor_controller extends script.base_script
{
    public decor_controller()
    {
    }

    public static final String STF              = "player_structure";
    public static final String DATATABLE_HEIGHT = "datatables/structure/cell_height.iff";

    // Guard rails against garbage from a modified client.
    public static final float  MAX_COORD        = 512.0f;   // cell-local metres
    public static final float  MAX_ANGLE        = 3600.0f;  // degrees; values are wrapped anyway
    public static final float  MAX_MOVE_PER_CMD = 64.0f;    // metres from current spot, same cell

    // ------------------------------------------------------------------

    public int decorSetTransform(obj_id self, obj_id target, String params, float defaultTime) throws InterruptedException
    {
        if (hasScript(self, performance.MUSIC_HEARTBEAT_SCRIPT))
        {
            sendSystemMessage(self, new string_id("player_structure", "cant_move_while_entertaining"));
            return SCRIPT_CONTINUE;
        }

        // ---- parse ---------------------------------------------------
        if (params == null)
        {
            return usage(self);
        }
        java.util.StringTokenizer st = new java.util.StringTokenizer(params);
        if (st.countTokens() != 8)
        {
            return usage(self);
        }

        obj_id item;
        obj_id cell;
        float x, y, z, yaw, pitch, roll;
        try
        {
            item  = obj_id.getObjId(Long.parseLong(st.nextToken()));
            cell  = obj_id.getObjId(Long.parseLong(st.nextToken()));
            x     = Float.parseFloat(st.nextToken());
            y     = Float.parseFloat(st.nextToken());
            z     = Float.parseFloat(st.nextToken());
            yaw   = Float.parseFloat(st.nextToken());
            pitch = Float.parseFloat(st.nextToken());
            roll  = Float.parseFloat(st.nextToken());
        }
        catch (NumberFormatException e)
        {
            return usage(self);
        }

        if (!isSaneCoord(x) || !isSaneCoord(y) || !isSaneCoord(z) || !isSaneAngle(yaw) || !isSaneAngle(pitch) || !isSaneAngle(roll))
        {
            sendSystemMessage(self, new string_id(STF, "not_valid_location"));
            return SCRIPT_CONTINUE;
        }

        yaw   = wrapDegrees(yaw);
        pitch = wrapDegrees(pitch);
        roll  = wrapDegrees(roll);

        // ---- object / cell / building --------------------------------
        if (!isIdValid(item) || !exists(item) || !isIdValid(cell) || !exists(cell))
        {
            sendSystemMessage(self, new string_id(STF, "rotate_what"));
            return SCRIPT_CONTINUE;
        }

        if (!isDecorTargetValid(self, item))
        {
            return SCRIPT_CONTINUE; // message already sent
        }

        obj_id structure = getTopMostContainer(item);
        if (getTopMostContainer(cell) != structure || cell == structure)
        {
            sendSystemMessage(self, new string_id(STF, "item_not_in_building"));
            return SCRIPT_CONTINUE;
        }

        // ---- rotation permissions ------------------------------------
        boolean isVendor        = hasCondition(item, CONDITION_VENDOR);
        boolean canRollAndPitch = player_structure.canRotateFurnitureInPitchRollAxes(self) || isGod(self);
        boolean wantsPitchRoll  = (pitch != 0.0f || roll != 0.0f);
        if (wantsPitchRoll && (!canRollAndPitch || isVendor))
        {
            sendSystemMessage(self, new string_id(STF, isVendor ? "cant_rotate_vendor" : "formet_rotratefurniture_degrees"));
            return SCRIPT_CONTINUE;
        }

        // ---- position validation -------------------------------------
        location current = getLocation(item);
        if (current == null)
        {
            sendSystemMessage(self, new string_id(STF, "error_move_item"));
            return SCRIPT_CONTINUE;
        }

        if (current.cell == cell)
        {
            float dx = x - current.x;
            float dy = y - current.y;
            float dz = z - current.z;
            if ((dx * dx + dy * dy + dz * dz) > (MAX_MOVE_PER_CMD * MAX_MOVE_PER_CMD))
            {
                sendSystemMessage(self, new string_id(STF, "not_valid_location"));
                return SCRIPT_CONTINUE;
            }
        }

        location dest = new location(x, y, z, current.area, cell);
        if (!isValidInteriorLocation(dest))
        {
            sendSystemMessage(self, new string_id(STF, "not_valid_location"));
            return SCRIPT_CONTINUE;
        }

        // Same per-cell height window as /moveFurniture UP/DOWN, applied
        // whenever the height or the cell changes.
        if ((y != current.y || cell != current.cell) && !isWithinCellHeightLimits(structure, cell, y))
        {
            sendSystemMessage(self, new string_id(STF, "not_valid_location"));
            return SCRIPT_CONTINUE;
        }

        // ---- apply ---------------------------------------------------
        session.logActivity(self, session.ACTIVITY_DECORATE);

        setLocation(item, dest);

        setQuaternion(item, 1.0f, 0.0f, 0.0f, 0.0f);
        if (yaw != 0.0f)
        {
            modifyYaw(item, yaw);
        }
        if (pitch != 0.0f)
        {
            modifyPitch(item, pitch);
        }
        if (roll != 0.0f)
        {
            modifyRoll(item, roll);
        }

        // Same notifications the stock move/rotate commands send, so any
        // item scripts that react to being moved keep working.
        dictionary moved = new dictionary();
        moved.put("newLoc", dest);
        messageTo(item, "furniture_moved", moved, 1.0f, false);
        messageTo(item, "furniture_rotated", null, 1.0f, false);

        return SCRIPT_CONTINUE;
    }

    // ------------------------------------------------------------------
    // Mirrors player_building.isMoveCommandValid(), minus its painting
    // side effect, plus the god-mode admin bypass and "unmoveable" check
    // from DoRestoreItemDecorationLayout().

    public boolean isDecorTargetValid(obj_id player, obj_id target) throws InterruptedException
    {
        location playerLoc = getLocation(player);
        if (playerLoc == null || !isIdValid(playerLoc.cell))
        {
            sendSystemMessage(player, new string_id(STF, "item_not_in_building"));
            return false;
        }

        obj_id structure = getTopMostContainer(playerLoc.cell);
        if (!isIdValid(structure))
        {
            return false;
        }

        if (hasObjVar(target, "noMoveItem") || hasObjVar(target, "unmoveable"))
        {
            sendSystemMessage(player, new string_id(STF, "cant_move_item"));
            return false;
        }

        if (static_item.isStaticItem(target))
        {
            String staticName = static_item.getStaticItemName(target);
            if (staticName != null && staticName.startsWith("item_publish_gift_magic_painting_"))
            {
                sendSystemMessage(player, new string_id(STF, "cant_move_item"));
                return false;
            }
        }

        // Magic paintings spawn a child object that the stock command
        // destroys on move; don't silently do that here.
        if (hasObjVar(target, "paintingId"))
        {
            sendSystemMessage(player, new string_id(STF, "cant_move_item"));
            return false;
        }

        if (getGameObjectType(structure) == GOT_building_factional && hasObjVar(structure, "hq"))
        {
            sendSystemMessage(player, new string_id(STF, "no_move_hq"));
            return false;
        }

        if (!player_structure.isAdmin(structure, player) && !isGod(player))
        {
            sendSystemMessage(player, new string_id(STF, "admin_move_only"));
            return false;
        }

        if (!canManipulateSkipNoTradeCheck(player, target, true, false, 0, true))
        {
            sendSystemMessage(player, new string_id(STF, "cant_manipulate"));
            return false;
        }

        if (isPlayer(target) || (isMob(target) && !hasCondition(target, CONDITION_VENDOR)))
        {
            sendSystemMessage(player, new string_id(STF, "cant_manipulate"));
            return false;
        }

        obj_id targetStructure = getTopMostContainer(target);
        if (structure != targetStructure || target == targetStructure)
        {
            sendSystemMessage(player, new string_id(STF, "item_not_in_building"));
            return false;
        }

        obj_id[] baseObjects = player_structure.getStructureBaseObjects(structure);
        if (baseObjects != null)
        {
            for (obj_id baseObject : baseObjects)
            {
                if (target == baseObject)
                {
                    sendSystemMessage(player, new string_id(STF, "cant_move_item"));
                    return false;
                }
            }
        }

        return true;
    }

    // ------------------------------------------------------------------

    public boolean isWithinCellHeightLimits(obj_id building, obj_id cell, float newY) throws InterruptedException
    {
        String buildingTemplate = getTemplateName(building);
        String cellName         = getCellName(building, cell);
        if (buildingTemplate == null || cellName == null || cellName.length() == 0)
        {
            return false;
        }

        String[] templates  = dataTableGetStringColumn(DATATABLE_HEIGHT, "template");
        String[] cells      = dataTableGetStringColumn(DATATABLE_HEIGHT, "cell");
        float[]  maxHeights = dataTableGetFloatColumn(DATATABLE_HEIGHT, "max_height");
        float[]  minHeights = dataTableGetFloatColumn(DATATABLE_HEIGHT, "min_height");
        if (templates == null || cells == null || maxHeights == null || minHeights == null)
        {
            return false;
        }

        for (int i = 0; i < templates.length; i++)
        {
            if (buildingTemplate.equals(templates[i]) && cellName.equals(cells[i]))
            {
                return newY >= minHeights[i] && newY <= maxHeights[i];
            }
        }

        // No row: same outcome as the stock UP/DOWN command (refuse).
        return false;
    }

    public String getCellName(obj_id building, obj_id cell) throws InterruptedException
    {
        String[] cellNames = getCellNames(building);
        if (cellNames == null)
        {
            return "";
        }
        for (String cellName : cellNames)
        {
            if (getCellId(building, cellName) == cell)
            {
                return cellName;
            }
        }
        return "";
    }

    // ------------------------------------------------------------------

    public int usage(obj_id self) throws InterruptedException
    {
        sendSystemMessageTestingOnly(self, "Usage: /decorSetTransform <oid> <cellId> <x> <y> <z> <yaw> <pitch> <roll>");
        return SCRIPT_CONTINUE;
    }

    public static boolean isSaneCoord(float v)
    {
        return !Float.isNaN(v) && !Float.isInfinite(v) && Math.abs(v) <= MAX_COORD;
    }

    public static boolean isSaneAngle(float v)
    {
        return !Float.isNaN(v) && !Float.isInfinite(v) && Math.abs(v) <= MAX_ANGLE;
    }

    // Wraps to (-180, 180].
    public static float wrapDegrees(float degrees)
    {
        float a = degrees % 360.0f;
        if (a <= -180.0f)
        {
            a += 360.0f;
        }
        else if (a > 180.0f)
        {
            a -= 360.0f;
        }
        return a;
    }
}
